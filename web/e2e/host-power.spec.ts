import { execFileSync } from "node:child_process";
import { expect, request, test } from "@playwright/test";
import { BASE_URL, call, OWNER_STATE } from "./core";
import { addMachine, haveHostBinaries, onMachine } from "./machine";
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
const orb = (script: string) => onMachine(MACHINE!, script);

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
    test.skip(!MACHINE || !haveHostBinaries, "set HAZELMINX_E2E_POWER_MACHINE, _AGENT_BIN and _PRIVILEGED_BIN");
    test.setTimeout(600_000);
    const hostName = `power-${mode}-${Date.now().toString(36)}`;
    const errors = watchErrors(page);
    await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
    // After a restart from inside, OrbStack runs no more commands in the machine until it restarts it itself.
    execFileSync("orb", ["restart", MACHINE!], { timeout: 120_000 });

    await addMachine(page, MACHINE!, hostName);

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
      const run = { jobId: decodeURIComponent(href!.split("job=").pop()!) };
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
