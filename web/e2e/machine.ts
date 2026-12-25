import { execFileSync, spawn } from "node:child_process";
import { expect, type Page } from "@playwright/test";

/** A real Linux host for the tests that need one: an OrbStack machine (`orb create debian:trixie <name>`). */
const AGENT = process.env.HAZELMINX_E2E_AGENT_BIN;
const PRIV = process.env.HAZELMINX_E2E_PRIVILEGED_BIN;
export const haveHostBinaries = !!AGENT && !!PRIV;

/** Runs a script as root on the machine and returns what it printed. */
export const onMachine = (machine: string, script: string) =>
  execFileSync("orb", ["-m", machine, "-u", "root", "sh", "-c", script], { encoding: "utf8", timeout: 120_000 });

/** Installs the agent and the executor on the machine as systemd services and adds it as host `name`. */
export async function addMachine(page: Page, machine: string, name: string) {
  await page.goto("/nodes/new");
  await page.getByLabel("顯示名稱").fill(name);
  await page.getByRole("button", { name: "產生註冊碼" }).click();
  const command = page.getByLabel("註冊指令");
  await expect(command).toBeVisible();
  const code = /HZX-[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}/.exec((await command.textContent()) ?? "")![0];
  const port = (process.env.HAZELMINX_E2E_AGENT_ADDR ?? "0.0.0.0:19891").split(":").pop();
  const url = `https://host.docker.internal:${port}`;
  const asAgent = "setpriv --reuid 65534 --regid 65534 --clear-groups";
  const unit = (description: string, extra: string, exec: string) =>
    `[Unit]\nDescription=${description}\nAfter=network-online.target\nWants=network-online.target\n` +
    `[Service]\n${extra}ExecStart=${exec}\nRestart=always\nRestartSec=1\n[Install]\nWantedBy=multi-user.target\n`;
  // `enroll` waits until the host is accepted on the screen, so the install runs beside the test.
  const install = spawn(
    "orb",
    [
      "-m",
      machine,
      "-u",
      "root",
      "sh",
      "-c",
      [
        "set -e",
        "systemctl disable --now hzx-agent.service hzx-priv.service 2>/dev/null || true",
        "rm -rf /opt/hzx && mkdir -p /opt/hzx/state && chmod 755 /opt/hzx",
        `cp '${AGENT!}' /opt/hzx/agent && cp '${PRIV!}' /opt/hzx/priv && chmod 755 /opt/hzx/agent /opt/hzx/priv`,
        "chown 65534:65534 /opt/hzx/state",
        `${asAgent} /opt/hzx/agent --config /nonexistent.toml --state-dir /opt/hzx/state --core-url ${url} enroll --core-url ${url} --code ${code}`,
        ": > /opt/hzx/priv.toml",
        `printf 'privileged_socket = "/run/hzx/priv.sock"\\n' > /opt/hzx/agent.toml`,
        `cat > /etc/systemd/system/hzx-priv.service <<'EOF'\n${unit(
          "HazelminX privileged executor (e2e)",
          "RuntimeDirectory=hzx\nRuntimeDirectoryMode=0755\nExecStartPost=/bin/sh -c 'for i in $(seq 100); do [ -S /run/hzx/priv.sock ] && break; sleep 0.1; done; chown 0:65534 /run/hzx/priv.sock'\n",
          "/opt/hzx/priv --config /opt/hzx/priv.toml --socket /run/hzx/priv.sock --issuer-key /opt/hzx/state/identity/privileged-issuer.pub --allowed-uid 65534 --ledger-dir /opt/hzx/ledger --log-format text run",
        )}EOF`,
        `cat > /etc/systemd/system/hzx-agent.service <<'EOF'\n${unit(
          "HazelminX agent (e2e)",
          "User=nobody\nGroup=nogroup\n",
          `/opt/hzx/agent --config /opt/hzx/agent.toml --state-dir /opt/hzx/state --core-url ${url} --log-format text run`,
        )}EOF`,
        "systemctl daemon-reload && systemctl enable --now hzx-priv.service hzx-agent.service",
      ].join("\n"),
    ],
    { stdio: "inherit" },
  );
  const installed = new Promise<number | null>((done) => install.on("exit", done));

  await page.getByRole("button", { name: "是這台，加入" }).click({ timeout: 90_000 });
  await expect(page.getByText(`${name} 已加入`)).toBeVisible();
  expect(await installed, "the install script on the machine").toBe(0);
}
