//! `disk_health` (ticket 020.3): reads SMART and NVMe health of the host's
//! disks with `smartctl --json`. It runs here, as root, because the agent's
//! account cannot open the block devices. It takes no parameters: the disks
//! are the ones the kernel lists under `/sys/block`, and the one command
//! line is fixed here.
//!
//! A disk whose health cannot be read is still reported, with the reason:
//! a USB bridge that does not pass SMART through, a virtual disk, a disk
//! that is asleep (it is not woken for this), a device without SMART.
//! Nothing here decides "healthy" without `smartctl` having said so.

use crate::command::{CommandRunner, CommandSpec, OutputSink};
use crate::executor::ActionResult;
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use time::OffsetDateTime;

pub const SMARTCTL: &str = "/usr/sbin/smartctl";
/// More disks than this are not read; the report says how many were left.
pub const MAX_DISKS: usize = 64;
/// How long one disk may take to answer. A failing disk can hold smartctl
/// for minutes; it is stopped instead, and the disk is reported unreadable.
pub const PER_DISK: Duration = Duration::from_secs(30);
/// How long the whole round may take; disks not reached are reported
/// unreadable, so one slow host does not hold an executor slot for long.
pub const ROUND: Duration = Duration::from_secs(300);

use hazelminx_protocol::storage::disk_health_reason as code;
pub use hazelminx_protocol::storage::{
    DiskHealth as Report, DiskHealthEntry as Disk, DiskHealthState as State,
};

fn bare(name: &str, state: State, code: &str, reason: impl Into<String>) -> Disk {
    Disk {
        name: name.to_string(),
        state,
        reason: Some(reason.into()),
        reason_code: Some(code.to_string()),
        model: None,
        protocol: None,
        temperature_celsius: None,
        power_on_hours: None,
        reallocated_sectors: None,
        pending_sectors: None,
        percentage_used: None,
        available_spare_percent: None,
        media_errors: None,
    }
}

/// What a `/sys/block` entry is, as far as health goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    /// A disk smartctl can be asked about.
    Physical,
    /// A disk the hypervisor provides; it has no SMART of its own.
    Virtual,
    /// Not a disk: loop, ram, device-mapper, md, optical, network block.
    NotADisk,
}

/// Classifies a kernel block device name. Names with anything but
/// lowercase letters and digits are not disks this action will touch, so
/// the name can go into an argument as it is.
pub fn classify(name: &str) -> Kind {
    if name.is_empty()
        || name.len() > 32
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    {
        return Kind::NotADisk;
    }
    const NOT_DISKS: &[&str] = &["loop", "ram", "zram", "dm", "md", "sr", "nbd", "zd", "fd"];
    if NOT_DISKS.iter().any(|p| {
        name.strip_prefix(p)
            .is_some_and(|rest| rest.is_empty() || rest.bytes().all(|b| b.is_ascii_digit()))
    }) {
        return Kind::NotADisk;
    }
    if name.starts_with("vd") || name.starts_with("xvd") {
        return Kind::Virtual;
    }
    Kind::Physical
}

/// The block devices under `sysroot/sys/block`, sorted, with their kind.
pub fn list(sysroot: &Path) -> Vec<(String, Kind)> {
    let mut out: Vec<(String, Kind)> = std::fs::read_dir(sysroot.join("sys/block"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .map(|name| {
            let kind = classify(&name);
            (name, kind)
        })
        .filter(|(_, kind)| *kind != Kind::NotADisk)
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// The one command line. `--nocheck=standby` leaves a sleeping disk asleep.
pub fn spec_for(name: &str) -> CommandSpec {
    CommandSpec::new(SMARTCTL)
        .arg("--json=c")
        .arg("--info")
        .arg("--health")
        .arg("--attributes")
        .arg("--nocheck=standby")
        .arg(format!("/dev/{name}"))
}

pub async fn run(runner: Arc<dyn CommandRunner>, sysroot: &Path) -> ActionResult {
    let report = read(runner, sysroot).await;
    Ok(serde_json::to_value(report).expect("Report serializes"))
}

pub async fn read(runner: Arc<dyn CommandRunner>, sysroot: &Path) -> Report {
    read_within(runner, sysroot, PER_DISK, ROUND).await
}

pub async fn read_within(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    per_disk: Duration,
    round: Duration,
) -> Report {
    let started = Instant::now();
    let all = list(sysroot);
    let now = OffsetDateTime::now_utc();
    let collected_at = now.replace_nanosecond(0).unwrap_or(now);
    if !sysroot.join(SMARTCTL.trim_start_matches('/')).exists() {
        return Report {
            collected_at,
            unavailable: Some(format!(
                "smartctl is not installed at {SMARTCTL} (package smartmontools)"
            )),
            disks: Vec::new(),
            skipped: 0,
        };
    }
    let skipped = all.len().saturating_sub(MAX_DISKS) as u64;
    let mut disks = Vec::new();
    for (name, kind) in all.into_iter().take(MAX_DISKS) {
        if kind == Kind::Virtual {
            disks.push(bare(
                &name,
                State::Unsupported,
                code::VIRTUAL_DISK,
                "virtual disk: the hypervisor does not pass SMART through",
            ));
            continue;
        }
        if started.elapsed() >= round {
            disks.push(bare(
                &name,
                State::Unreadable,
                code::ROUND_TIMEOUT,
                "not read: the round ran out of time on the disks before it",
            ));
            continue;
        }
        // The output holds serial numbers; it is parsed here, not streamed.
        // Dropping the run on a timeout stops smartctl (kill on drop).
        let run = runner.run(spec_for(&name), OutputSink::discard());
        let disk = match tokio::time::timeout(per_disk, run).await {
            Err(_) => bare(
                &name,
                State::Unreadable,
                code::TIMEOUT,
                format!(
                    "smartctl did not answer within {} seconds and was stopped",
                    per_disk.as_secs()
                ),
            ),
            Ok(Err(e)) => bare(
                &name,
                State::Unreadable,
                code::TOOL_FAILED,
                format!("could not run smartctl: {e}"),
            ),
            Ok(Ok(out)) if out.truncated => bare(
                &name,
                State::Unreadable,
                code::TOOL_FAILED,
                "smartctl's answer was too long to read",
            ),
            Ok(Ok(out)) => parse(&name, out.exit_code, &out.stdout),
        };
        disks.push(disk);
    }
    Report {
        collected_at,
        unavailable: None,
        disks,
        skipped,
    }
}

// smartctl exit status bits (smartctl(8), EXIT STATUS).
const EXIT_OPEN_FAILED: i64 = 1 << 1;
const EXIT_DISK_FAILING: i64 = 1 << 3;
const EXIT_PREFAIL_BELOW_THRESHOLD: i64 = 1 << 4;

// NVMe critical warning bits (NVMe base specification, SMART / Health log).
const NVME_SPARE_LOW: u64 = 1 << 0;
const NVME_TEMPERATURE: u64 = 1 << 1;
const NVME_RELIABILITY_DEGRADED: u64 = 1 << 2;
const NVME_READ_ONLY: u64 = 1 << 3;
const NVME_BACKUP_FAILED: u64 = 1 << 4;

/// Turns one smartctl JSON answer into a [`Disk`]. `exit_code` is the
/// process's; the JSON repeats it, and the JSON's is used when present.
pub fn parse(name: &str, exit_code: Option<i32>, stdout: &[u8]) -> Disk {
    let Ok(v) = serde_json::from_slice::<Value>(stdout) else {
        return bare(
            name,
            State::Unreadable,
            code::TOOL_FAILED,
            match exit_code {
                Some(c) => format!("smartctl exited with {c} and no readable answer"),
                None => "smartctl was stopped by a signal".to_string(),
            },
        );
    };
    let status = v["smartctl"]["exit_status"]
        .as_i64()
        .or(exit_code.map(i64::from))
        .unwrap_or(0);
    let messages: Vec<&str> = v["smartctl"]["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m["string"].as_str())
        .collect();
    let said = |needle: &str| {
        messages
            .iter()
            .any(|m| m.to_ascii_lowercase().contains(needle))
    };

    let mut d = bare(name, State::Ok, "", "");
    d.reason = None;
    d.reason_code = None;
    d.model = v["model_name"]
        .as_str()
        .or(v["scsi_model_name"].as_str())
        .map(clip);
    d.protocol = v["device"]["protocol"].as_str().map(clip);
    d.power_on_hours = v["power_on_time"]["hours"].as_u64();
    d.temperature_celsius = v["temperature"]["current"].as_i64();

    let unreadable = |d: Disk, state: State, code: &str, reason: &str| Disk {
        state,
        reason: Some(reason.to_string()),
        reason_code: Some(code.to_string()),
        ..d
    };
    if said("unknown usb bridge") {
        return unreadable(
            d,
            State::Unsupported,
            code::USB_BRIDGE,
            "USB bridge does not pass SMART through",
        );
    }
    if said("standby") || said("sleep mode") {
        return unreadable(
            d,
            State::Unreadable,
            code::ASLEEP,
            "the disk is asleep and was not woken for a health read",
        );
    }
    if status & EXIT_OPEN_FAILED != 0 {
        let why = messages.first().copied().unwrap_or("no reason given");
        return unreadable(
            d,
            State::Unreadable,
            code::OPEN_FAILED,
            &format!("smartctl could not open the device: {}", clip(why)),
        );
    }
    if v["smart_support"]["available"].as_bool() == Some(false) {
        return unreadable(
            d,
            State::Unsupported,
            code::NO_SMART,
            "the device does not support SMART",
        );
    }
    if v["smart_support"]["enabled"].as_bool() == Some(false) {
        return unreadable(
            d,
            State::Unsupported,
            code::SMART_OFF,
            "SMART is switched off on this device",
        );
    }

    let mut failing: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let passed = v["smart_status"]["passed"].as_bool();
    if passed == Some(false) || status & EXIT_DISK_FAILING != 0 {
        failing.push("the disk reports that it is failing".to_string());
    }
    if status & EXIT_PREFAIL_BELOW_THRESHOLD != 0 {
        warnings.push("a pre-failure attribute is at or below its threshold".to_string());
    }

    // ATA attributes by id.
    let attr = |id: u64| {
        v["ata_smart_attributes"]["table"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|a| a["id"].as_u64() == Some(id))
            .and_then(|a| a["raw"]["value"].as_u64())
    };
    d.reallocated_sectors = attr(5);
    d.pending_sectors = attr(197);
    if let Some(n) = d.reallocated_sectors.filter(|n| *n > 0) {
        warnings.push(format!("{n} reallocated sectors"));
    }
    if let Some(n) = d.pending_sectors.filter(|n| *n > 0) {
        warnings.push(format!("{n} sectors waiting to be reallocated"));
    }
    if let Some(n) = attr(198).filter(|n| *n > 0) {
        warnings.push(format!("{n} sectors that could not be read offline"));
    }

    // NVMe health log.
    let nvme = &v["nvme_smart_health_information_log"];
    if nvme.is_object() {
        d.temperature_celsius = d.temperature_celsius.or(nvme["temperature"].as_i64());
        d.percentage_used = nvme["percentage_used"].as_u64();
        d.available_spare_percent = nvme["available_spare"].as_u64();
        d.media_errors = nvme["media_errors"].as_u64();
        let warning = nvme["critical_warning"].as_u64().unwrap_or(0);
        if warning & NVME_RELIABILITY_DEGRADED != 0 {
            failing.push("the drive reports degraded reliability".to_string());
        }
        if warning & NVME_READ_ONLY != 0 {
            failing.push("the drive has gone read-only".to_string());
        }
        if warning & NVME_SPARE_LOW != 0 {
            failing.push("spare capacity is below the drive's threshold".to_string());
        }
        if warning & NVME_TEMPERATURE != 0 {
            warnings.push("temperature is outside the drive's limits".to_string());
        }
        if warning & NVME_BACKUP_FAILED != 0 {
            warnings.push("the volatile memory backup has failed".to_string());
        }
        if let Some(p) = d.percentage_used.filter(|p| *p >= 100) {
            warnings.push(format!("{p}% of the rated endurance is used"));
        }
        if let Some(n) = d.media_errors.filter(|n| *n > 0) {
            warnings.push(format!("{n} media errors"));
        }
    }

    if !failing.is_empty() {
        d.state = State::Failing;
        failing.extend(warnings);
        d.reason = Some(failing.join("; "));
    } else if !warnings.is_empty() {
        d.state = State::Warning;
        d.reason = Some(warnings.join("; "));
    } else if passed.is_none() && !nvme.is_object() {
        // smartctl answered but gave no verdict: nothing says "healthy".
        d.state = State::Unreadable;
        d.reason = Some("smartctl gave no health verdict for this device".to_string());
        d.reason_code = Some(code::NO_VERDICT.to_string());
    }
    d
}

/// Device-supplied text is kept short and free of control characters.
fn clip(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect::<String>()
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{RecordingRunner, output};

    const ATA_OK: &str = r#"{"smartctl":{"exit_status":0},"device":{"name":"/dev/sda","protocol":"ATA"},
      "model_name":"WDC WD40EFRX-68N32N0","smart_support":{"available":true,"enabled":true},
      "smart_status":{"passed":true},"temperature":{"current":34},"power_on_time":{"hours":41213},
      "ata_smart_attributes":{"table":[{"id":5,"name":"Reallocated_Sector_Ct","raw":{"value":0}},
        {"id":197,"name":"Current_Pending_Sector","raw":{"value":0}},{"id":198,"raw":{"value":0}}]}}"#;

    const NVME_OK: &str = r#"{"smartctl":{"exit_status":0},"device":{"name":"/dev/nvme0n1","protocol":"NVMe"},
      "model_name":"Samsung SSD 980 PRO 1TB","smart_status":{"passed":true},
      "nvme_smart_health_information_log":{"critical_warning":0,"temperature":41,"available_spare":100,
        "available_spare_threshold":10,"percentage_used":3,"media_errors":0},"power_on_time":{"hours":812}}"#;

    #[test]
    fn a_healthy_ata_disk() {
        let d = parse("sda", Some(0), ATA_OK.as_bytes());
        assert_eq!(d.state, State::Ok);
        assert_eq!(d.reason, None);
        assert_eq!(d.model.as_deref(), Some("WDC WD40EFRX-68N32N0"));
        assert_eq!(d.protocol.as_deref(), Some("ATA"));
        assert_eq!(d.temperature_celsius, Some(34));
        assert_eq!(d.power_on_hours, Some(41213));
        assert_eq!(d.reallocated_sectors, Some(0));
        assert_eq!(d.pending_sectors, Some(0));
    }

    #[test]
    fn a_healthy_nvme_drive() {
        let d = parse("nvme0n1", Some(0), NVME_OK.as_bytes());
        assert_eq!(d.state, State::Ok);
        assert_eq!(d.temperature_celsius, Some(41));
        assert_eq!(d.percentage_used, Some(3));
        assert_eq!(d.available_spare_percent, Some(100));
        assert_eq!(d.media_errors, Some(0));
    }

    #[test]
    fn reallocated_or_pending_sectors_are_a_warning_with_the_counts() {
        let text = ATA_OK
            .replace(
                r#""id":5,"name":"Reallocated_Sector_Ct","raw":{"value":0}"#,
                r#""id":5,"raw":{"value":8}"#,
            )
            .replace(
                r#""id":197,"name":"Current_Pending_Sector","raw":{"value":0}"#,
                r#""id":197,"raw":{"value":2}"#,
            );
        let d = parse("sda", Some(0), text.as_bytes());
        assert_eq!(d.state, State::Warning);
        assert_eq!(
            d.reason.as_deref(),
            Some("8 reallocated sectors; 2 sectors waiting to be reallocated")
        );
    }

    #[test]
    fn a_disk_that_says_it_is_failing_is_failing_even_with_exit_zero_or_bit_three() {
        let said = ATA_OK.replace(r#""passed":true"#, r#""passed":false"#);
        assert_eq!(parse("sda", Some(0), said.as_bytes()).state, State::Failing);
        let bit = ATA_OK.replace(r#""exit_status":0"#, r#""exit_status":8"#);
        let d = parse("sda", Some(8), bit.as_bytes());
        assert_eq!(d.state, State::Failing);
        assert_eq!(
            d.reason.as_deref(),
            Some("the disk reports that it is failing")
        );
    }

    #[test]
    fn nvme_critical_warning_bits() {
        let with = |bits: u64| {
            NVME_OK.replace(
                r#""critical_warning":0"#,
                &format!(r#""critical_warning":{bits}"#),
            )
        };
        // Reliability degraded and read-only are failures; temperature alone is a warning.
        assert_eq!(
            parse("nvme0n1", Some(0), with(4).as_bytes()).state,
            State::Failing
        );
        assert_eq!(
            parse("nvme0n1", Some(0), with(8).as_bytes()).state,
            State::Failing
        );
        assert_eq!(
            parse("nvme0n1", Some(0), with(1).as_bytes()).state,
            State::Failing
        );
        let hot = parse("nvme0n1", Some(0), with(2).as_bytes());
        assert_eq!(hot.state, State::Warning);
        assert_eq!(
            hot.reason.as_deref(),
            Some("temperature is outside the drive's limits")
        );
    }

    #[test]
    fn a_worn_out_nvme_drive_is_a_warning() {
        let text = NVME_OK.replace(r#""percentage_used":3"#, r#""percentage_used":104"#);
        let d = parse("nvme0n1", Some(0), text.as_bytes());
        assert_eq!(d.state, State::Warning);
        assert_eq!(
            d.reason.as_deref(),
            Some("104% of the rated endurance is used")
        );
    }

    #[test]
    fn a_usb_bridge_without_smart_is_unsupported_and_says_so() {
        let text = r#"{"smartctl":{"exit_status":1,"messages":[{"string":"/dev/sdb: Unknown USB bridge [0x152d:0x0578 (0x204)]","severity":"error"},
          {"string":"Please specify device type with the -d option.","severity":"error"}]}}"#;
        let d = parse("sdb", Some(1), text.as_bytes());
        assert_eq!(d.state, State::Unsupported);
        assert_eq!(
            d.reason.as_deref(),
            Some("USB bridge does not pass SMART through")
        );
    }

    #[test]
    fn a_sleeping_disk_is_not_woken_and_not_called_healthy() {
        let text = r#"{"smartctl":{"exit_status":2,"messages":[{"string":"Device is in STANDBY mode, exit(2)","severity":"information"}]},
          "device":{"protocol":"ATA"},"model_name":"ST8000"}"#;
        let d = parse("sdc", Some(2), text.as_bytes());
        assert_eq!(d.state, State::Unreadable);
        assert_eq!(d.model.as_deref(), Some("ST8000"));
        assert!(d.reason.unwrap().contains("asleep"));
    }

    #[test]
    fn a_device_that_cannot_be_opened_gives_smartctls_reason() {
        let text = r#"{"smartctl":{"exit_status":2,"messages":[{"string":"Smartctl open device: /dev/sdd failed: No such device","severity":"error"}]}}"#;
        let d = parse("sdd", Some(2), text.as_bytes());
        assert_eq!(d.state, State::Unreadable);
        assert!(d.reason.unwrap().contains("No such device"));
    }

    #[test]
    fn no_smart_support_and_smart_switched_off_are_unsupported() {
        let none = r#"{"smartctl":{"exit_status":4},"smart_support":{"available":false}}"#;
        assert_eq!(
            parse("mmcblk0", Some(4), none.as_bytes()).state,
            State::Unsupported
        );
        let off =
            r#"{"smartctl":{"exit_status":0},"smart_support":{"available":true,"enabled":false}}"#;
        let d = parse("sda", Some(0), off.as_bytes());
        assert_eq!(d.state, State::Unsupported);
        assert_eq!(
            d.reason.as_deref(),
            Some("SMART is switched off on this device")
        );
    }

    #[test]
    fn an_answer_without_a_verdict_is_not_called_healthy() {
        let text = r#"{"smartctl":{"exit_status":0},"device":{"protocol":"SCSI"},"scsi_model_name":"PERC H730"}"#;
        let d = parse("sda", Some(0), text.as_bytes());
        assert_eq!(d.state, State::Unreadable);
        assert_eq!(d.model.as_deref(), Some("PERC H730"));
    }

    /// Every unsupported or unreadable answer names its reason with a
    /// fixed code; a readable disk has none.
    #[test]
    fn unsupported_and_unreadable_disks_carry_a_reason_code() {
        let code = |name: &str, exit: i32, text: &str| {
            parse(name, Some(exit), text.as_bytes()).reason_code
        };
        let msg = |m: &str| {
            format!(r#"{{"smartctl":{{"exit_status":2,"messages":[{{"string":"{m}"}}]}}}}"#)
        };
        assert_eq!(
            code(
                "sdb",
                1,
                &msg("/dev/sdb: Unknown USB bridge [0x152d:0x0578]")
            )
            .as_deref(),
            Some("usb_bridge")
        );
        assert_eq!(
            code("sdc", 2, &msg("Device is in STANDBY mode, exit(2)")).as_deref(),
            Some("asleep")
        );
        assert_eq!(
            code(
                "sdd",
                2,
                &msg("Smartctl open device: /dev/sdd failed: No such device")
            )
            .as_deref(),
            Some("open_failed")
        );
        assert_eq!(
            code("sda", 4, r#"{"smart_support":{"available":false}}"#).as_deref(),
            Some("no_smart")
        );
        assert_eq!(
            code(
                "sda",
                0,
                r#"{"smart_support":{"available":true,"enabled":false}}"#
            )
            .as_deref(),
            Some("smart_off")
        );
        assert_eq!(
            code("sda", 0, r#"{"device":{"protocol":"SCSI"}}"#).as_deref(),
            Some("no_verdict")
        );
        assert_eq!(code("sda", 1, "not json").as_deref(), Some("tool_failed"));
        assert_eq!(code("sda", 0, ATA_OK), None);
        // A warning's details are its numbers and reason, not a code.
        let worn = NVME_OK.replace(r#""percentage_used":3"#, r#""percentage_used":104"#);
        assert_eq!(code("nvme0n1", 0, &worn), None);
    }

    #[test]
    fn garbage_or_a_signal_is_unreadable() {
        assert_eq!(parse("sda", Some(1), b"not json").state, State::Unreadable);
        let d = parse("sda", None, b"");
        assert_eq!(
            d.reason.as_deref(),
            Some("smartctl was stopped by a signal")
        );
    }

    #[test]
    fn device_text_is_clipped_and_stripped_of_control_characters() {
        let text = format!(
            r#"{{"smartctl":{{"exit_status":0}},"model_name":"evil\u001b[31m{}","smart_status":{{"passed":true}}}}"#,
            "x".repeat(500)
        );
        let d = parse("sda", Some(0), text.as_bytes());
        let model = d.model.unwrap();
        assert!(
            model.starts_with("evil[31m") && model.len() == 120,
            "{model}"
        );
    }

    #[test]
    fn only_real_and_virtual_disks_are_listed() {
        for (name, kind) in [
            ("sda", Kind::Physical),
            ("nvme0n1", Kind::Physical),
            ("mmcblk0", Kind::Physical),
            ("vda", Kind::Virtual),
            ("xvdb", Kind::Virtual),
            ("loop0", Kind::NotADisk),
            ("dm-0", Kind::NotADisk),
            ("md0", Kind::NotADisk),
            ("sr0", Kind::NotADisk),
            ("zram0", Kind::NotADisk),
            ("nbd3", Kind::NotADisk),
            ("", Kind::NotADisk),
            ("sda;rm", Kind::NotADisk),
            ("../sda", Kind::NotADisk),
            ("-x", Kind::NotADisk),
        ] {
            assert_eq!(classify(name), kind, "{name}");
        }
        // "md" and "sr" are prefixes of nothing else here, but a disk whose
        // name merely starts with those letters is still a disk.
        assert_eq!(classify("mdx"), Kind::Physical);
    }

    fn host(dir: &Path, disks: &[&str], smartctl: bool) {
        for d in disks {
            std::fs::create_dir_all(dir.join("sys/block").join(d)).unwrap();
        }
        if smartctl {
            std::fs::create_dir_all(dir.join("usr/sbin")).unwrap();
            std::fs::write(dir.join("usr/sbin/smartctl"), "").unwrap();
        }
    }

    #[tokio::test]
    async fn without_smartctl_nothing_is_run_and_the_report_says_why() {
        let dir = tempfile::tempdir().unwrap();
        host(dir.path(), &["sda"], false);
        let runner = Arc::new(RecordingRunner::default());
        let r = read(runner.clone(), dir.path()).await;
        assert!(r.unavailable.unwrap().contains("smartmontools"));
        assert!(r.disks.is_empty());
        assert!(runner.calls().is_empty());
    }

    #[tokio::test]
    async fn each_physical_disk_is_asked_once_with_the_fixed_command_line() {
        let dir = tempfile::tempdir().unwrap();
        host(
            dir.path(),
            &["sda", "nvme0n1", "vda", "loop0", "dm-0"],
            true,
        );
        let runner = Arc::new(RecordingRunner::with_replies([
            output(0, NVME_OK),
            output(0, ATA_OK),
        ]));
        let v = run(runner.clone(), dir.path()).await.unwrap();
        // Sorted by name: nvme0n1, sda, vda. The virtual disk is not asked.
        assert_eq!(v["disks"][0]["name"], "nvme0n1");
        assert_eq!(v["disks"][0]["state"], "ok");
        assert_eq!(v["disks"][1]["name"], "sda");
        assert_eq!(v["disks"][2]["name"], "vda");
        assert_eq!(v["disks"][2]["state"], "unsupported");
        assert_eq!(v["disks"][2]["reasonCode"], "virtual_disk");
        assert_eq!(v["disks"][0]["reasonCode"], serde_json::Value::Null);
        assert_eq!(v["disks"][0]["temperatureCelsius"], 41);
        assert!(v["collectedAt"].as_str().unwrap().ends_with('Z'));
        assert_eq!(v["disks"].as_array().unwrap().len(), 3);
        assert_eq!(v["skipped"], 0);
        let calls = runner.calls();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].program, std::path::PathBuf::from(SMARTCTL));
        let args: Vec<String> = calls[1]
            .args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args,
            [
                "--json=c",
                "--info",
                "--health",
                "--attributes",
                "--nocheck=standby",
                "/dev/sda"
            ]
        );
    }

    /// A runner whose first command never answers.
    struct StuckFirst {
        calls: std::sync::atomic::AtomicUsize,
    }
    impl CommandRunner for StuckFirst {
        fn run(
            &self,
            _: CommandSpec,
            _: OutputSink,
        ) -> crate::BoxFuture<'static, std::io::Result<crate::command::CommandOutput>> {
            let n = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Box::pin(async move {
                if n == 0 {
                    std::future::pending::<()>().await;
                }
                Ok(output(0, ATA_OK))
            })
        }
    }

    #[tokio::test]
    async fn a_disk_that_holds_smartctl_is_given_up_on_and_the_others_are_still_read() {
        let dir = tempfile::tempdir().unwrap();
        host(dir.path(), &["sda", "sdb"], true);
        let runner = Arc::new(StuckFirst {
            calls: Default::default(),
        });
        let r = read_within(
            runner,
            dir.path(),
            Duration::from_millis(50),
            Duration::from_secs(60),
        )
        .await;
        assert_eq!(r.disks[0].state, State::Unreadable);
        assert!(
            r.disks[0]
                .reason
                .as_deref()
                .unwrap()
                .contains("did not answer")
        );
        assert_eq!(r.disks[1].state, State::Ok);
    }

    #[tokio::test]
    async fn disks_not_reached_before_the_round_ends_are_unreadable_not_healthy() {
        let dir = tempfile::tempdir().unwrap();
        host(dir.path(), &["sda", "sdb", "sdc"], true);
        let runner = Arc::new(RecordingRunner::default());
        // A round with no time at all: nothing is asked.
        let r = read_within(
            runner.clone(),
            dir.path(),
            Duration::from_secs(1),
            Duration::ZERO,
        )
        .await;
        assert!(runner.calls().is_empty());
        assert_eq!(r.disks.len(), 3);
        assert!(r.disks.iter().all(|d| d.state == State::Unreadable
            && d.reason.as_deref().unwrap().contains("ran out of time")));
    }

    /// Names under /sys/block come from the kernel, but nothing that is not
    /// plain letters and digits is ever put on a command line.
    #[tokio::test]
    async fn hostile_block_device_names_never_reach_a_command_line() {
        let dir = tempfile::tempdir().unwrap();
        host(
            dir.path(),
            &[
                "sda;reboot",
                "$(id)",
                "-h",
                "sd a",
                "sda|id",
                "nvme0n1`id`",
                "sdb",
            ],
            true,
        );
        let runner = Arc::new(RecordingRunner::with_replies([output(0, ATA_OK)]));
        let r = read(runner.clone(), dir.path()).await;
        assert_eq!(r.disks.len(), 1);
        assert_eq!(r.disks[0].name, "sdb");
        let calls = runner.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].args.last().unwrap().to_string_lossy(), "/dev/sdb");
        // Never through a shell: the program is smartctl itself.
        assert_eq!(calls[0].program, std::path::PathBuf::from(SMARTCTL));
    }

    #[tokio::test]
    async fn more_disks_than_the_limit_are_counted_not_read() {
        let dir = tempfile::tempdir().unwrap();
        let names: Vec<String> = (0..MAX_DISKS + 3).map(|i| format!("sd{i}")).collect();
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        host(dir.path(), &refs, true);
        let runner = Arc::new(RecordingRunner::default());
        let r = read(runner.clone(), dir.path()).await;
        assert_eq!(r.disks.len(), MAX_DISKS);
        assert_eq!(r.skipped, 3);
        assert_eq!(runner.calls().len(), MAX_DISKS);
    }
}
