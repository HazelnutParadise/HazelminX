//! The closed set of actions the executor performs. Adding one means adding a
//! variant here (with typed parameters from [`crate::params`]), a permission
//! name, its ledger declaration in [`Action::ledger_decl`] (what it changes,
//! or that it only reads; spec 55.1), and a handler arm in
//! [`crate::executor::HostExecutor`]. There is
//! deliberately no shell, script or "raw command" variant; if one is ever
//! added it must require [`PERM_SHELL`], which no container-level grant
//! carries (SEC-005).

use crate::compose_manifest::{
    ComposeManifest, ComposeProjectName, EnvironmentId, RevisionId, Sha256Hex,
};
use crate::handlers::accounts::apply::{self as account, AccountAct};
use crate::handlers::packages::apply::{self, PackagePlan, PlanNames};
use crate::handlers::packages::source::{self, NewSource, SourceName};
use crate::handlers::packages::{PackageChange, PackageQuery};
use crate::handlers::processes::ProcessAct;
use crate::handlers::ssh::{self, KeyAct};
use crate::handlers::unit_config::{self, UnitSettings};
use crate::handlers::units::UnitVerb;
use crate::ledger::entry::{ChangeKind, Target};
use crate::ledger::recorder::{Declared, LedgerDecl};
use crate::params::{HostPath, PackageName, RestartableUnit, UnitName, UserName};
use hazelminx_protocol::packages::PackageManager;
use hazelminx_protocol::processes::ProcessRef;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const PERM_HOST_INFO_READ: &str = "host.info.read";
pub const PERM_HOST_PACKAGES_READ: &str = "host.packages.read";
/// Installing, updating and removing packages: their scripts run as root.
pub const PERM_HOST_PACKAGES_MANAGE: &str = "host.packages.manage";
/// Adding and removing package sources. Its own permission: it decides whose
/// software the host trusts from now on (ticket 021.6).
pub const PERM_HOST_PACKAGES_SOURCES: &str = "host.packages.sources";
pub const PERM_HOST_SERVICES_READ: &str = "host.services.read";
pub const PERM_HOST_SERVICES_MANAGE: &str = "host.services.manage";
/// Reading and changing unit settings. Its own permission: whoever can set
/// `ExecStart=` can run any program as root (ticket 022.3).
pub const PERM_HOST_SERVICES_CONFIGURE: &str = "host.services.configure";
pub const PERM_HOST_PROCESSES_READ: &str = "host.processes.read";
pub const PERM_HOST_PROCESSES_MANAGE: &str = "host.processes.manage";
pub const PERM_HOST_ACCOUNTS_READ: &str = "host.accounts.read";
/// Changing accounts, their groups, passwords and sudo: whoever has it can
/// make himself root.
pub const PERM_HOST_ACCOUNTS_MANAGE: &str = "host.accounts.manage";
pub const PERM_HOST_SSH_READ: &str = "host.ssh.read";
/// Changing who gets in with a key, root among them.
pub const PERM_HOST_SSH_KEYS_MANAGE: &str = "host.ssh.keys.manage";
pub const PERM_HOST_LEDGER_READ: &str = "host.ledger.read";
pub const PERM_HOST_ENGINES_READ: &str = "host.engines.read";
pub const PERM_HOST_STORAGE_READ: &str = "host.storage.read";
pub const PERM_HOST_COMPOSE_CHECK: &str = "host.compose.check";
pub const PERM_HOST_COMPOSE_DEPLOY: &str = "host.compose.deploy";
/// Restarting or powering off the host. Its own permission: managing
/// services does not carry it (ticket 025.2).
pub const PERM_HOST_POWER: &str = "host.power";

/// What `host_power` asks systemd for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerMode {
    Reboot,
    Poweroff,
}

impl PowerMode {
    /// The `systemctl` verb, which is also the wire spelling.
    pub fn verb(self) -> &'static str {
        match self {
            PowerMode::Reboot => "reboot",
            PowerMode::Poweroff => "poweroff",
        }
    }

    /// The target systemd starts for this mode; the ledger records the
    /// change against it.
    pub fn target(self) -> UnitName {
        let name = match self {
            PowerMode::Reboot => "reboot.target",
            PowerMode::Poweroff => "poweroff.target",
        };
        UnitName::try_from(name.to_string()).expect("a fixed, valid unit name")
    }
}
/// The platform's Compose directory: `<project>/revisions/<revision>/` per
/// deployment and `<project>/data/` for persistent data (decision 0035).
pub const COMPOSE_ROOT: &str = "/var/lib/hazelminx/compose";
/// Reserved for a future terminal/script action; listed so grant issuers and
/// reviewers treat it as a separate high-risk permission (spec 32.2).
pub const PERM_SHELL: &str = "host.shell";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    /// Hostname, OS release, kernel and uptime from the host's own files.
    /// (Struct variants, not unit variants: serde only enforces
    /// `deny_unknown_fields` on the former.)
    SystemInfo {},
    /// Packages with a newer candidate version, via the detected package manager.
    ListPackageUpdates {},
    /// Packages whose name or description holds the words (ticket 021.1).
    PackageSearch { query: PackageQuery },
    /// One package: its versions, what it needs and how big it is.
    PackageShow { name: PackageName },
    /// Where packages come from and whether that is checked.
    PackageSources {},
    /// What a change would install, update and remove. Changes nothing.
    PackageSimulate { change: PackageChange },
    /// What the package database holds about these packages now (ticket
    /// 021.3).
    PackageState { names: PlanNames },
    /// Carries the change out, only if it still comes to exactly `plan`
    /// (ticket 021.2).
    PackageApply {
        change: PackageChange,
        plan: PackagePlan,
    },
    /// Adds a package source with its own key, once its index could be read
    /// with that key (ticket 021.6).
    PackageSourceAdd { source: NewSource },
    /// Removes a source HazelminX added, if it is still the one `digest`
    /// names.
    PackageSourceRemove {
        manager: PackageManager,
        name: SourceName,
        digest: Sha256Hex,
    },
    /// `systemctl restart <unit>` followed by `systemctl is-active <unit>`.
    /// Targets and the units that change the host's power state are refused
    /// when the parameters are read.
    RestartService { unit: RestartableUnit },
    /// The host's services and timers as systemd reports them (ticket 022.1).
    UnitList {},
    /// One unit with its dependencies.
    UnitInspect { unit: UnitName },
    /// One fixed `systemctl` verb on one unit, refused when the unit does
    /// not support it, changes the host's power state or is the platform's
    /// own.
    UnitControl {
        unit: RestartableUnit,
        verb: UnitVerb,
    },
    /// The files a unit's settings come from, with their content.
    UnitConfigRead { unit: RestartableUnit },
    /// Writes, or without `content` removes, HazelminX's own drop-in for one
    /// unit. `expected` is the digest of the drop-in the change was made
    /// from; without it there must be no drop-in.
    UnitConfigWrite {
        unit: RestartableUnit,
        #[serde(default)]
        expected: Option<Sha256Hex>,
        #[serde(default)]
        content: Option<UnitSettings>,
    },
    /// The host's processes, or the one that has `pid` now, without their
    /// arguments (ticket 023.1).
    ProcessList {
        #[serde(default)]
        pid: Option<u32>,
    },
    /// Ends one process or changes its priority, only while it is still the
    /// one `process` names.
    ProcessControl {
        process: ProcessRef,
        act: ProcessAct,
    },
    /// The host's own accounts and groups, and who can use sudo (ticket
    /// 023.2).
    AccountList {},
    /// One account and what still uses it.
    AccountInspect { name: UserName },
    /// One change to one account. `uid` is the account's own; only a new one
    /// comes without.
    AccountApply {
        name: UserName,
        #[serde(default)]
        uid: Option<u32>,
        act: AccountAct,
    },
    /// How sshd is set, its host keys and the keys of one account or all
    /// (ticket 026.1).
    SshRead {
        #[serde(default)]
        name: Option<UserName>,
    },
    /// One change to one public key in `file`, which must be a file sshd
    /// reads this account's keys from. `expected` is the digest the change
    /// was made from; without it there must be no such file.
    SshKeyApply {
        name: UserName,
        uid: u32,
        file: HostPath,
        #[serde(default)]
        expected: Option<Sha256Hex>,
        act: KeyAct,
    },
    /// Raw host-ledger lines after `after_seq`, for Core's copy (55.1).
    LedgerExport {
        after_seq: u64,
        #[serde(default)]
        limit: Option<u32>,
        /// Stop before the page's lines exceed this many bytes (at least one
        /// line is always returned), so a page fits one channel message.
        #[serde(default)]
        max_bytes: Option<u32>,
    },
    /// Which container engines the host has: programs, units, sockets and
    /// what each socket answers (ticket 039.1).
    EngineInspect {},
    /// How much of each local filesystem a fixed set of directories holds,
    /// by category (ticket 030.1). No parameters: roots and limits are fixed.
    StorageUsage {},
    /// SMART and NVMe health of the host's disks, read with `smartctl`
    /// (ticket 020.3). No parameters: the disks are the kernel's list.
    DiskHealth {},
    /// Restarts or powers off the host through systemd (ticket 025.2).
    HostPower { mode: PowerMode },
    /// Host pre-checks of one Compose revision (ticket 044.2): the files are
    /// laid out in a private temporary directory, read with the native
    /// `docker compose config`, and checked; nothing on the host changes.
    ComposeCheck { manifest: ComposeManifest },
    /// Writes the revision under [`COMPOSE_ROOT`] and runs
    /// `docker compose up` for it, after the same checks.
    ComposeDeploy { manifest: ComposeManifest },
    /// Brings a Compose project back to a revision deployed earlier
    /// (ticket 046): the revision's files and the manifest saved with them
    /// stay on the host, and `digest` must be that manifest's digest.
    ComposeRestore {
        project: ComposeProjectName,
        environment: EnvironmentId,
        revision: RevisionId,
        digest: Sha256Hex,
    },
}

impl Action {
    /// All kind names, in the wire spelling. Used to tell "unknown action"
    /// from "bad parameters".
    pub const KINDS: &'static [&'static str] = &[
        "system_info",
        "list_package_updates",
        "package_search",
        "package_show",
        "package_sources",
        "package_simulate",
        "package_state",
        "package_apply",
        "package_source_add",
        "package_source_remove",
        "restart_service",
        "unit_list",
        "unit_inspect",
        "unit_control",
        "unit_config_read",
        "unit_config_write",
        "process_list",
        "process_control",
        "account_list",
        "account_inspect",
        "account_apply",
        "ssh_read",
        "ssh_key_apply",
        "ledger_export",
        "engine_inspect",
        "storage_usage",
        "disk_health",
        "host_power",
        "compose_check",
        "compose_deploy",
        "compose_restore",
    ];

    pub fn kind(&self) -> &'static str {
        match self {
            Action::SystemInfo {} => "system_info",
            Action::ListPackageUpdates {} => "list_package_updates",
            Action::PackageSearch { .. } => "package_search",
            Action::PackageShow { .. } => "package_show",
            Action::PackageSources {} => "package_sources",
            Action::PackageSimulate { .. } => "package_simulate",
            Action::PackageState { .. } => "package_state",
            Action::PackageApply { .. } => "package_apply",
            Action::PackageSourceAdd { .. } => "package_source_add",
            Action::PackageSourceRemove { .. } => "package_source_remove",
            Action::RestartService { .. } => "restart_service",
            Action::UnitList {} => "unit_list",
            Action::UnitInspect { .. } => "unit_inspect",
            Action::UnitControl { .. } => "unit_control",
            Action::UnitConfigRead { .. } => "unit_config_read",
            Action::UnitConfigWrite { .. } => "unit_config_write",
            Action::ProcessList { .. } => "process_list",
            Action::ProcessControl { .. } => "process_control",
            Action::AccountList {} => "account_list",
            Action::AccountInspect { .. } => "account_inspect",
            Action::AccountApply { .. } => "account_apply",
            Action::SshRead { .. } => "ssh_read",
            Action::SshKeyApply { .. } => "ssh_key_apply",
            Action::LedgerExport { .. } => "ledger_export",
            Action::EngineInspect {} => "engine_inspect",
            Action::StorageUsage {} => "storage_usage",
            Action::DiskHealth {} => "disk_health",
            Action::HostPower { .. } => "host_power",
            Action::ComposeCheck { .. } => "compose_check",
            Action::ComposeDeploy { .. } => "compose_deploy",
            Action::ComposeRestore { .. } => "compose_restore",
        }
    }

    /// What this action changes on the host. Read-only actions say so;
    /// every other action names each target and the kind of change, and the
    /// executor records it in the host ledger before and after running.
    pub fn ledger_decl(&self) -> LedgerDecl {
        match self {
            Action::SystemInfo {}
            | Action::ListPackageUpdates {}
            | Action::PackageSearch { .. }
            | Action::PackageShow { .. }
            | Action::PackageSources {}
            | Action::PackageSimulate { .. }
            | Action::PackageState { .. }
            | Action::UnitList {}
            | Action::UnitInspect { .. }
            | Action::UnitConfigRead { .. }
            | Action::ProcessList { .. }
            | Action::AccountList {}
            | Action::AccountInspect { .. }
            | Action::SshRead { .. }
            | Action::LedgerExport { .. }
            | Action::EngineInspect {}
            | Action::StorageUsage {}
            | Action::DiskHealth {}
            | Action::ComposeCheck { .. } => LedgerDecl::ReadOnly,
            Action::PackageApply { plan, .. } => {
                let all = |change: ChangeKind, names: &mut dyn Iterator<Item = PackageName>| {
                    names
                        .map(|name| Declared {
                            target: Target::Package { name },
                            change,
                        })
                        .collect::<Vec<_>>()
                };
                LedgerDecl::Changes(
                    [
                        all(ChangeKind::Install, &mut plan.install()),
                        all(ChangeKind::Upgrade, &mut plan.upgrade()),
                        all(ChangeKind::Remove, &mut plan.remove()),
                    ]
                    .concat(),
                )
            }
            Action::PackageSourceAdd { source } => source_files(source.files(), ChangeKind::Create),
            Action::PackageSourceRemove { manager, name, .. } => {
                source_files(source::files(*manager, name), ChangeKind::Delete)
            }
            Action::ComposeDeploy { manifest } => {
                let project = manifest.project.as_str();
                let path = |p: String| Target::Path {
                    path: HostPath::try_from(p).expect("validated names make a valid host path"),
                };
                LedgerDecl::Changes(vec![
                    Declared {
                        target: path(COMPOSE_ROOT.to_string()),
                        change: ChangeKind::Create,
                    },
                    Declared {
                        target: path(format!("{COMPOSE_ROOT}/{project}")),
                        change: ChangeKind::Create,
                    },
                    Declared {
                        target: path(format!(
                            "{COMPOSE_ROOT}/{project}/revisions/{}",
                            manifest.revision.as_str()
                        )),
                        change: ChangeKind::Create,
                    },
                    Declared {
                        target: path(format!("{COMPOSE_ROOT}/{project}/data")),
                        change: ChangeKind::Create,
                    },
                    Declared {
                        target: path(format!(
                            "{COMPOSE_ROOT}/{project}/manifests/{}.json",
                            manifest.revision.as_str()
                        )),
                        change: ChangeKind::Create,
                    },
                    Declared {
                        target: Target::ComposeProject {
                            project: manifest.project.clone(),
                            environment: manifest.environment.clone(),
                        },
                        change: ChangeKind::Modify,
                    },
                ])
            }
            Action::ComposeRestore {
                project,
                environment,
                ..
            } => LedgerDecl::Changes(vec![Declared {
                target: Target::ComposeProject {
                    project: project.clone(),
                    environment: environment.clone(),
                },
                change: ChangeKind::Modify,
            }]),
            Action::ProcessControl { process, act } => LedgerDecl::Changes(vec![Declared {
                target: Target::Process {
                    pid: process.pid,
                    start_ticks: process.start_ticks,
                },
                change: match act {
                    ProcessAct::Terminate {} | ProcessAct::Kill {} => ChangeKind::Stop,
                    ProcessAct::Priority { .. } => ChangeKind::Modify,
                },
            }]),
            Action::AccountApply { name, act, .. } => {
                LedgerDecl::Changes(account::declared(name, act))
            }
            Action::SshKeyApply { file, act, .. } => LedgerDecl::Changes(vec![Declared {
                target: Target::Path { path: file.clone() },
                change: match act {
                    KeyAct::Disable { .. } => ChangeKind::Disable,
                    KeyAct::Enable { .. } => ChangeKind::Enable,
                    _ => ChangeKind::Modify,
                },
            }]),
            Action::HostPower { mode } => LedgerDecl::Changes(vec![Declared {
                target: Target::SystemdUnit {
                    unit: mode.target(),
                },
                change: ChangeKind::Start,
            }]),
            Action::UnitControl { unit, verb } => LedgerDecl::Changes(vec![Declared {
                target: Target::SystemdUnit {
                    unit: unit.unit().clone(),
                },
                change: match verb {
                    UnitVerb::Start => ChangeKind::Start,
                    UnitVerb::Stop => ChangeKind::Stop,
                    UnitVerb::Restart => ChangeKind::Restart,
                    UnitVerb::Reload => ChangeKind::Modify,
                    UnitVerb::Enable => ChangeKind::Enable,
                    UnitVerb::Disable => ChangeKind::Disable,
                },
            }]),
            Action::UnitConfigWrite {
                unit,
                expected,
                content,
            } => {
                let path = |p: String| Target::Path {
                    path: HostPath::try_from(p).expect("a unit name makes a valid host path"),
                };
                LedgerDecl::Changes(vec![
                    Declared {
                        target: path(unit_config::drop_in_dir(unit)),
                        change: if content.is_some() {
                            ChangeKind::Create
                        } else {
                            ChangeKind::Delete
                        },
                    },
                    Declared {
                        target: path(unit_config::drop_in_path(unit)),
                        change: match (expected, content) {
                            (_, None) => ChangeKind::Delete,
                            (None, Some(_)) => ChangeKind::Create,
                            (Some(_), Some(_)) => ChangeKind::Modify,
                        },
                    },
                ])
            }
            Action::RestartService { unit } => LedgerDecl::Changes(vec![Declared {
                target: Target::SystemdUnit {
                    unit: unit.unit().clone(),
                },
                change: ChangeKind::Restart,
            }]),
        }
    }

    /// The digest a grant's `binding` must equal for this action, when the
    /// action is bound to its content (decision 0035).
    pub fn binding(&self) -> Option<String> {
        match self {
            Action::ComposeCheck { manifest } | Action::ComposeDeploy { manifest } => {
                let text = format!("{}:{}", self.kind(), manifest.digest());
                Some(hex::encode(Sha256::digest(text.as_bytes())))
            }
            Action::ComposeRestore { digest, .. } => {
                let text = format!("{}:{}", self.kind(), digest.as_str());
                Some(hex::encode(Sha256::digest(text.as_bytes())))
            }
            // Bound to the mode: a grant issued for a restart cannot be
            // spent on a power-off.
            Action::HostPower { mode } => {
                let text = format!("{}:{}", self.kind(), mode.verb());
                Some(hex::encode(Sha256::digest(text.as_bytes())))
            }
            // Bound to the unit and the verb: a grant to reload one service
            // cannot be spent on stopping another.
            Action::UnitControl { unit, verb } => {
                let text = format!("{}:{}:{}", self.kind(), verb.verb(), unit.as_str());
                Some(hex::encode(Sha256::digest(text.as_bytes())))
            }
            // Bound to the process and what is done to it.
            Action::ProcessControl { process, act } => {
                let text = format!(
                    "{}:{}:{}:{}:{}",
                    self.kind(),
                    act.binding(),
                    process.pid,
                    process.start_ticks,
                    process.boot_id
                );
                Some(hex::encode(Sha256::digest(text.as_bytes())))
            }
            Action::AccountApply { name, uid, act } => Some(account::binding(name, *uid, act)),
            Action::SshKeyApply {
                name,
                uid,
                file,
                expected,
                act,
            } => Some(ssh::binding(name, *uid, file, expected.as_ref(), act)),
            Action::PackageApply { change, plan } => Some(apply::binding(change, plan)),
            Action::PackageSourceAdd { source } => Some(source::add_binding(source)),
            Action::PackageSourceRemove {
                manager,
                name,
                digest,
            } => Some(source::remove_binding(*manager, name, digest.as_str())),
            // Bound to the unit, what the drop-in was and what it becomes.
            Action::UnitConfigWrite {
                unit,
                expected,
                content,
            } => {
                let was = expected.as_ref().map_or("none", |s| s.as_str());
                let becomes = content.as_ref().map(|c| c.sha256());
                let text = format!(
                    "{}:{}:{was}:{}",
                    self.kind(),
                    unit.as_str(),
                    becomes.as_deref().unwrap_or("none")
                );
                Some(hex::encode(Sha256::digest(text.as_bytes())))
            }
            _ => None,
        }
    }

    /// The single permission a grant must list for this action.
    pub fn required_permission(&self) -> &'static str {
        Self::permission_for_kind(self.kind()).expect("every variant is in KINDS")
    }

    /// Permission for a kind name, or `None` when the kind does not exist.
    pub fn permission_for_kind(kind: &str) -> Option<&'static str> {
        match kind {
            "system_info" => Some(PERM_HOST_INFO_READ),
            "list_package_updates"
            | "package_search"
            | "package_show"
            | "package_sources"
            | "package_simulate"
            | "package_state" => Some(PERM_HOST_PACKAGES_READ),
            "package_apply" => Some(PERM_HOST_PACKAGES_MANAGE),
            "package_source_add" | "package_source_remove" => Some(PERM_HOST_PACKAGES_SOURCES),
            "restart_service" | "unit_control" => Some(PERM_HOST_SERVICES_MANAGE),
            "unit_list" | "unit_inspect" => Some(PERM_HOST_SERVICES_READ),
            "unit_config_read" | "unit_config_write" => Some(PERM_HOST_SERVICES_CONFIGURE),
            "process_list" => Some(PERM_HOST_PROCESSES_READ),
            "process_control" => Some(PERM_HOST_PROCESSES_MANAGE),
            "account_list" | "account_inspect" => Some(PERM_HOST_ACCOUNTS_READ),
            "account_apply" => Some(PERM_HOST_ACCOUNTS_MANAGE),
            "ssh_read" => Some(PERM_HOST_SSH_READ),
            "ssh_key_apply" => Some(PERM_HOST_SSH_KEYS_MANAGE),
            "ledger_export" => Some(PERM_HOST_LEDGER_READ),
            "engine_inspect" => Some(PERM_HOST_ENGINES_READ),
            "storage_usage" | "disk_health" => Some(PERM_HOST_STORAGE_READ),
            "host_power" => Some(PERM_HOST_POWER),
            "compose_check" => Some(PERM_HOST_COMPOSE_CHECK),
            "compose_deploy" | "compose_restore" => Some(PERM_HOST_COMPOSE_DEPLOY),
            _ => None,
        }
    }
}

fn source_files(f: source::Files, change: ChangeKind) -> LedgerDecl {
    LedgerDecl::Changes(
        [f.key, f.entry]
            .map(|p| Declared {
                target: Target::Path {
                    path: HostPath::try_from(p).expect("a source name makes a valid host path"),
                },
                change,
            })
            .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_restore_is_bound_to_the_saved_manifest_digest() {
        let a: Action = serde_json::from_value(
            json!({"kind": "compose_restore", "project": "shop-prod-web",
            "environment": "env:/var/run/docker.sock", "revision": "r1", "digest": "a".repeat(64)}),
        )
        .unwrap();
        // Core's composedeploy.RestoreBinding gives the same value.
        assert_eq!(
            a.binding().unwrap(),
            "9589d941761f0a8c83add835cb15af2e33d558c885db549e4677892a4d3605e6"
        );
        assert_eq!(a.required_permission(), PERM_HOST_COMPOSE_DEPLOY);
        assert!(matches!(a.ledger_decl(), LedgerDecl::Changes(c) if c.len() == 1));
        for bad in [
            json!({"kind": "compose_restore", "project": "shop-prod-web", "environment": "env:/var/run/docker.sock",
                "revision": "r1", "digest": "a".repeat(64), "path": "/etc"}),
            json!({"kind": "compose_restore", "project": "shop-prod-web", "environment": "env:/var/run/docker.sock",
                "revision": "r1", "digest": "A".repeat(64)}),
        ] {
            assert!(serde_json::from_value::<Action>(bad).is_err());
        }
    }

    #[test]
    fn a_process_grant_is_for_one_act_on_one_process() {
        let of = |pid: u32, start: u64, boot: &str, act: serde_json::Value| -> Action {
            serde_json::from_value(json!({"kind": "process_control", "act": act,
                "process": {"pid": pid, "startTicks": start, "bootId": boot}}))
            .unwrap()
        };
        let term = json!({"verb": "terminate"});
        let a = of(42, 7, "b1", term.clone());
        // Core's hostprocesses.Binding gives the same value.
        assert_eq!(
            a.binding().unwrap(),
            hex::encode(Sha256::digest(b"process_control:terminate:42:7:b1"))
        );
        for other in [
            of(43, 7, "b1", term.clone()),
            of(42, 8, "b1", term.clone()),
            of(42, 7, "b2", term),
            of(42, 7, "b1", json!({"verb": "kill"})),
            of(42, 7, "b1", json!({"verb": "priority", "nice": 5})),
        ] {
            assert_ne!(a.binding(), other.binding(), "{other:?}");
        }
        assert_eq!(a.required_permission(), PERM_HOST_PROCESSES_MANAGE);
        for bad in [
            json!({"verb": "priority", "nice": 20}),
            json!({"verb": "priority", "nice": -21}),
            json!({"verb": "priority"}),
            json!({"verb": "terminate", "signal": 9}),
            json!({"verb": "stop"}),
        ] {
            assert!(
                serde_json::from_value::<Action>(json!({"kind": "process_control", "act": bad,
                    "process": {"pid": 42, "startTicks": 7, "bootId": "b1"}}))
                .is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn a_unit_control_grant_is_for_one_verb_on_one_unit() {
        let of = |unit: &str, verb: &str| -> Action {
            serde_json::from_value(json!({"kind": "unit_control", "unit": unit, "verb": verb}))
                .unwrap()
        };
        let a = of("nginx.service", "reload");
        assert_eq!(a.required_permission(), PERM_HOST_SERVICES_MANAGE);
        assert_ne!(a.binding(), of("nginx.service", "stop").binding());
        assert_ne!(a.binding(), of("ssh.service", "reload").binding());
        assert_eq!(
            a.binding().unwrap(),
            hex::encode(Sha256::digest(b"unit_control:reload:nginx.service"))
        );
        for (unit, verb) in [
            ("reboot.target", "start"),
            ("systemd-poweroff.service", "start"),
            ("nginx.service", "mask"),
            ("nginx.service", "stop; reboot"),
            ("--now", "enable"),
        ] {
            let v = json!({"kind": "unit_control", "unit": unit, "verb": verb});
            assert!(
                serde_json::from_value::<Action>(v).is_err(),
                "{unit} {verb}"
            );
        }
        for v in [
            json!({"kind": "unit_list"}),
            json!({"kind": "unit_inspect", "unit": "a.timer"}),
        ] {
            let a: Action = serde_json::from_value(v).unwrap();
            assert_eq!(a.required_permission(), PERM_HOST_SERVICES_READ);
            assert_eq!(a.ledger_decl(), LedgerDecl::ReadOnly);
        }
    }

    #[test]
    fn a_unit_config_grant_is_for_one_content_over_one_state() {
        let of = |v: serde_json::Value| serde_json::from_value::<Action>(v);
        let write = |unit: &str, expected: Option<String>, content: Option<&str>| {
            of(
                json!({"kind": "unit_config_write", "unit": unit, "expected": expected,
                "content": content}),
            )
        };
        let nice = "[Service]\nNice=5\n";
        let a = write("nginx.service", None, Some(nice)).unwrap();
        // Core's hostunits.ConfigBinding gives the same value.
        let text = format!(
            "unit_config_write:nginx.service:none:{}",
            hex::encode(Sha256::digest(nice.as_bytes()))
        );
        assert_eq!(
            a.binding().unwrap(),
            hex::encode(Sha256::digest(text.as_bytes()))
        );
        for other in [
            write("ssh.service", None, Some(nice)),
            write("nginx.service", Some("a".repeat(64)), Some(nice)),
            write("nginx.service", None, Some("[Service]\nNice=6\n")),
            write("nginx.service", None, None),
        ] {
            assert_ne!(a.binding(), other.unwrap().binding());
        }
        // Managing or listing services does not carry it.
        for kind in ["unit_config_read", "unit_config_write"] {
            assert_eq!(
                Action::permission_for_kind(kind),
                Some(PERM_HOST_SERVICES_CONFIGURE)
            );
        }
        let long = "#".repeat(unit_config::MAX_SETTINGS + 1);
        for bad in [
            write("systemd-poweroff.service", None, Some(nice)),
            write("reboot.target", None, Some(nice)),
            write("../x.service", None, Some(nice)),
            write("nginx.service", None, Some("[Service]\nNice=5\u{0}\n")),
            write("nginx.service", None, Some("[Service]\nNice=5\u{1b}[0m\n")),
            write("nginx.service", None, Some(" \n")),
            write("nginx.service", None, Some(&long)),
            write("nginx.service", Some("zz".into()), Some(nice)),
            of(
                json!({"kind": "unit_config_write", "unit": "a.service", "content": nice, "path": "/etc/x"}),
            ),
        ] {
            assert!(bad.is_err());
        }
    }

    #[test]
    fn host_power_takes_two_modes_and_has_its_own_permission() {
        for (mode, target) in [("reboot", "reboot.target"), ("poweroff", "poweroff.target")] {
            let a: Action =
                serde_json::from_value(json!({"kind": "host_power", "mode": mode})).unwrap();
            assert_eq!(a.kind(), "host_power");
            assert_eq!(a.required_permission(), PERM_HOST_POWER);
            // Core's hostpower.Binding gives the same values.
            assert_eq!(
                a.binding().unwrap(),
                match mode {
                    "reboot" => "eaae0fef3e70f99c9c34f3ada0a3e2aaffd9f2e89d9cce3a25ace4b865d017d7",
                    _ => "837b44c0046970e1fb76d6f743cb636cff5169959c55789974199f835367204e",
                }
            );
            assert_eq!(
                a.ledger_decl(),
                LedgerDecl::Changes(vec![Declared {
                    target: Target::SystemdUnit {
                        unit: UnitName::try_from(target.to_string()).unwrap()
                    },
                    change: ChangeKind::Start
                }])
            );
            assert_eq!(
                serde_json::to_value(&a).unwrap(),
                json!({"kind": "host_power", "mode": mode})
            );
        }
        for bad in [
            json!({"kind": "host_power"}),
            json!({"kind": "host_power", "mode": "halt"}),
            json!({"kind": "host_power", "mode": "kexec"}),
            json!({"kind": "host_power", "mode": "Reboot"}),
            json!({"kind": "host_power", "mode": "reboot --force"}),
            json!({"kind": "host_power", "mode": ["reboot"]}),
            json!({"kind": "host_power", "mode": "reboot", "force": true}),
            json!({"kind": "host_power", "mode": "reboot", "when": "+0"}),
        ] {
            assert!(
                serde_json::from_value::<Action>(bad.clone()).is_err(),
                "{bad}"
            );
        }
        // No other permission reaches it.
        for perm in [
            PERM_HOST_SERVICES_MANAGE,
            PERM_HOST_COMPOSE_DEPLOY,
            PERM_HOST_INFO_READ,
        ] {
            assert_ne!(Action::permission_for_kind("host_power"), Some(perm));
        }
    }

    #[test]
    fn every_kind_has_a_permission_and_round_trips() {
        for kind in Action::KINDS {
            assert!(Action::permission_for_kind(kind).is_some(), "{kind}");
        }
        let a: Action =
            serde_json::from_value(json!({"kind": "restart_service", "unit": "nginx.service"}))
                .unwrap();
        assert_eq!(a.kind(), "restart_service");
        assert_eq!(a.required_permission(), PERM_HOST_SERVICES_MANAGE);
        let back = serde_json::to_value(&a).unwrap();
        assert_eq!(
            back,
            json!({"kind": "restart_service", "unit": "nginx.service"})
        );
        let s: Action = serde_json::from_value(json!({"kind": "system_info"})).unwrap();
        assert_eq!(s.required_permission(), PERM_HOST_INFO_READ);
    }

    #[test]
    fn every_action_declares_its_host_changes() {
        let unit = RestartableUnit::try_from("nginx.service".to_string()).unwrap();
        assert_eq!(Action::SystemInfo {}.ledger_decl(), LedgerDecl::ReadOnly);
        assert_eq!(
            Action::ListPackageUpdates {}.ledger_decl(),
            LedgerDecl::ReadOnly
        );
        assert_eq!(
            Action::LedgerExport {
                after_seq: 0,
                limit: None,
                max_bytes: None
            }
            .ledger_decl(),
            LedgerDecl::ReadOnly
        );
        assert_eq!(
            Action::RestartService { unit: unit.clone() }.ledger_decl(),
            LedgerDecl::Changes(vec![Declared {
                target: Target::SystemdUnit {
                    unit: unit.into_unit()
                },
                change: ChangeKind::Restart
            }])
        );
        let e: Action =
            serde_json::from_value(json!({"kind": "ledger_export", "after_seq": 3})).unwrap();
        assert_eq!(e.required_permission(), PERM_HOST_LEDGER_READ);
        assert_eq!(Action::EngineInspect {}.ledger_decl(), LedgerDecl::ReadOnly);
        let i: Action = serde_json::from_value(json!({"kind": "engine_inspect"})).unwrap();
        assert_eq!(i.required_permission(), PERM_HOST_ENGINES_READ);
        assert!(
            serde_json::from_value::<Action>(json!({"kind": "engine_inspect", "socket": "/x"}))
                .is_err()
        );
    }

    #[test]
    fn there_is_no_shell_script_or_raw_command_action() {
        for kind in ["shell", "script", "exec", "run", "command", "terminal"] {
            assert!(!Action::KINDS.contains(&kind));
            assert!(Action::permission_for_kind(kind).is_none());
            let r = serde_json::from_value::<Action>(json!({"kind": kind, "cmd": "id"}));
            assert!(r.is_err(), "{kind}");
        }
        assert_ne!(PERM_SHELL, PERM_HOST_SERVICES_MANAGE);
    }

    #[test]
    fn extra_or_invalid_parameters_are_rejected() {
        assert!(
            serde_json::from_value::<Action>(json!({"kind": "system_info", "cmd": "id"})).is_err()
        );
        assert!(
            serde_json::from_value::<Action>(
                json!({"kind": "restart_service", "unit": "nginx.service; id"})
            )
            .is_err()
        );
        assert!(serde_json::from_value::<Action>(json!({"kind": "restart_service"})).is_err());
        // Issue #262: no grant for restart_service reaches the host's power state.
        for unit in ["reboot.target", "poweroff.target", "systemd-halt.service"] {
            assert!(
                serde_json::from_value::<Action>(json!({"kind": "restart_service", "unit": unit}))
                    .is_err(),
                "{unit}"
            );
        }
    }
}
