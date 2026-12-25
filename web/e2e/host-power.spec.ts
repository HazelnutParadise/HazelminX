import { execFileSync, spawn } from "node:child_process";
import { expect, request, test } from "@playwright/test";
import { BASE_URL, call, OWNER_STATE } from "./core";
import { scanIssues, seedPrefs, watchErrors } from "./scan";

/**
 * Restarting a real host through an approved plan (ticket 025.2, decision 0042), from the request to the
 * job's verification. It needs a host that really restarts and gets a new boot id, so it runs only when
 * all three are set:
 *
 *   HAZELMINX_E2E_POWER_MACHINE   the name of an OrbStack Linux machine that may be restarted
 *                                 (`orb create debian:trixie <name>`); a Docker container will not do,
 *                                 its boot id is the Docker host's
 *   HAZELMINX_E2E_AGENT_BIN       Linux build of hazelminx-agent, at a path under the home directory
 *   HAZELMINX_E2E_PRIVILEGED_BIN  Linux build of hazelminx-privileged, likewise
 *
 * and Core's agent listener is reachable from the machine: HAZELMINX_E2E_AGENT_ADDR=0.0.0.0:19891.
 * The agent and the executor are installed as systemd services, so they come back with the machine.
 */
const MACHINE = process.env.HAZELMINX_E2E_POWER_MACHINE;
const AGENT = process.env.HAZELMINX_E2E_AGENT_BIN;
const PRIV = process.env.HAZELMINX_E2E_PRIVILEGED_BIN;

const orb = (script: string) =>
  execFileSync("orb", ["-m", MACHINE!, "-u", "root", "sh", "-c", script], { encoding: "utf8", timeout: 120_000 });

type Facts = { facts?: { bootId?: { value: string | null } } | null };
type Job = {
  state: string;
  errorSummary?: string;
  completion?: { checks: { name: string; passed: boolean; detail?: string }[] };
};

// One machine: the two runs take turns.
test.describe.configure({ mode: "serial" });

for (const mode of ["reboot", "poweroff"] as const) {
  test(`${mode}: through an approved plan, and the job passes only on what the host shows afterwards`, async ({
    page,
  }) => {
    test.skip(!MACHINE || !AGENT || !PRIV, "set HAZELMINX_E2E_POWER_MACHINE, _AGENT_BIN and _PRIVILEGED_BIN");
    test.setTimeout(600_000);
    const hostName = `power-${mode}-${Date.now().toString(36)}`;
    const errors = watchErrors(page);
    await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
    // After a restart from inside, OrbStack runs no more commands in the machine until it restarts it itself.
    execFileSync("orb", ["restart", MACHINE!], { timeout: 120_000 });

    await page.goto("/nodes/new");
    await page.getByLabel("顯示名稱").fill(hostName);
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
        MACHINE!,
        "-u",
        "root",
        "sh",
        "-c",
        [
          "set -e",
          "systemctl disable --now hzx-agent.service hzx-priv.service 2>/dev/null || true",
          "rm -rf /opt/hzx && mkdir -p /opt/hzx/state && chmod 755 /opt/hzx",
          `cp '${AGENT}' /opt/hzx/agent && cp '${PRIV}' /opt/hzx/priv && chmod 755 /opt/hzx/agent /opt/hzx/priv`,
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
    await expect(page.getByText(`${hostName} 已加入`)).toBeVisible();
    expect(await installed, "the install script on the machine").toBe(0);

    const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
    try {
      const nodes = (await call(owner, "GET", `/nodes?q=${hostName}`)) as { items: { id: string; name: string }[] };
      const nodeId = nodes.items.find((n) => n.name === hostName)!.id;
      const bootId = async () =>
        ((await call(owner, "GET", `/nodes/${nodeId}/host`)) as Facts).facts?.bootId?.value ?? "";
      await expect.poll(bootId, { timeout: 60_000, intervals: [1_000] }).toMatch(/^[0-9a-f-]{36}$/);
      const before = await bootId();
      // What the machine itself says, read before it goes down.
      expect(orb("cat /proc/sys/kernel/random/boot_id").trim()).toBe(before);

      // Through the screen: the host's menu, what stops, the plan with its checks, then approve and run.
      await page.goto(`/nodes/${nodeId}`);
      await page.getByRole("button", { name: `${hostName} 的更多操作` }).click();
      const label = mode === "reboot" ? "重新開機" : "關機";
      await page.getByRole("menuitem", { name: label, exact: true }).click();
      const first = page.getByRole("dialog", { name: `${label} ${hostName}？` });
      await expect(first.getByText("目前沒有工作在這台主機上執行。").first()).toBeVisible();
      for (const [width, shot] of [
        [1440, "wide"],
        [360, "narrow"],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        expect(await scanIssues(page), `power dialog (${mode}) @${width}`).toEqual([]);
        await page.screenshot({ path: `test-results/power-${mode}-impact-${shot}.png` });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await first.getByRole("button", { name: "產生計畫" }).click();
      const review = page.getByRole("dialog", { name: `${label} ${hostName}？確認計畫` });
      await expect(review.getByText(`計畫已產生。批准後會立刻送到主機${label}。`)).toBeVisible();
      expect(await scanIssues(page), `power plan (${mode})`).toEqual([]);
      await page.screenshot({ path: `test-results/power-${mode}-plan.png` });
      await review.getByRole("button", { name: label, exact: true }).click();
      const sent = page.getByRole("dialog", { name: `已送出${label}：${hostName}` });
      const href = await sent.getByRole("link", { name: "查看這個工作" }).getAttribute("href");
      await page.screenshot({ path: `test-results/power-${mode}-sent.png` });
      const run = { jobId: decodeURIComponent(href!.split("/").pop()!) };
      expect(errors, "page and console errors").toEqual([]);

      const job = async () => ((await call(owner, "GET", `/jobs/${run.jobId}`)) as { job: Job }).job;
      const seen: string[] = [];
      await expect
        .poll(
          async () => {
            const st = (await job()).state;
            if (seen.at(-1) !== st) seen.push(st);
            return st;
          },
          { timeout: 420_000, intervals: [1_000] },
        )
        .toMatch(/^(succeeded|failed|needs_attention|rolled_back)$/);
      const done = await job();
      console.log(`host.power job states: ${seen.join(" → ")}`);
      console.log(
        `host.power job: ${JSON.stringify({ state: done.state, error: done.errorSummary, checks: done.completion?.checks })}`,
      );
      expect(done.state, JSON.stringify(done)).toBe("succeeded");
      if (mode === "reboot") {
        const restarted = done.completion!.checks.find((c) => c.name === "restarted")!;
        expect(restarted.passed).toBe(true);
        const after = await bootId();
        expect(after).not.toBe(before);
        expect(restarted.detail).toContain(after);
        expect(restarted.detail).toContain(before);
        console.log(`boot id before ${before}, after ${after}`);
      } else {
        const off = done.completion!.checks.find((c) => c.name === "powered-off")!;
        expect(off.passed).toBe(true);
        expect(off.detail).toContain("by hand");
        // The machine is really off, and stays off.
        const state = () =>
          execFileSync("orb", ["list"], { encoding: "utf8" })
            .split("\n")
            .find((l) => l.startsWith(`${MACHINE} `)) ?? "";
        await expect.poll(state, { timeout: 60_000, intervals: [1_000] }).toMatch(/\bstopped\b/);
        const node = (await call(owner, "GET", `/nodes/${nodeId}`)) as { node: { connection: { state: string } } };
        expect(node.node.connection.state).toBe("offline");
        console.log(`machine after poweroff: ${state().replace(/\s+/g, " ")}`);
      }
      await call(owner, "POST", `/nodes/${nodeId}/remove`, { mode: "unmanage" }).catch(() => undefined);
    } finally {
      await owner.dispose();
    }
  });
}
