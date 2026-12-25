import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { expect, request, test, type Page } from "@playwright/test";
import { BASE_URL, call, E2E_DIR, enrollAs, fakeHost, OWNER_STATE } from "./core";
import { addMachine, haveHostBinaries, onMachine } from "./machine";
import { expectFocusRing, tabTo } from "./keyboard";
import { scanIssues, settled, seedPrefs, watchErrors } from "./scan";

/**
 * 系統 › 程序 and 使用者 (ticket 023.4). The first two tests replace Core's replies about them, because the
 * simulated host has no agent, and scan every screen in both themes and widths. The third runs the flow on a
 * real host; it takes the same variables as host-units.spec.ts, and sudo installed on the machine.
 */
// A step that cannot be done says so soon, not when the whole test runs out of time.
test.use({ actionTimeout: 10_000 });
const MACHINE = process.env.HAZELMINX_E2E_UNITS_MACHINE;
const SHOTS = join(E2E_DIR, "shots");
const NOW = new Date().toISOString();
const BOOT = "11111111-2222-3333-4444-555555555555";
/** Anybody with an account on the host can call a program this. */
const HOSTILE = '<img src=x onerror="window.pwned=91234"> \u202Etxt';
const LONG = "a-very-long-program-name-without-any-break-that-somebody-could-run-0123456789-0123456789";

async function scanScreen(page: Page, errors: string[], label: string) {
  mkdirSync(SHOTS, { recursive: true });
  for (const [width, mode] of [
    [1440, "dark"],
    [360, "dark"],
    [1440, "light"],
    [360, "light"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((m) => document.documentElement.setAttribute("data-mode", m), mode);
    await settled(page);
    await page.screenshot({ path: join(SHOTS, `admin-${label}-${width}-${mode}.png`) });
    expect(await scanIssues(page), `${label} @${width} ${mode}`).toEqual([]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-mode", "dark"));
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(errors, `${label}: page and console errors`).toEqual([]);
}

/** Enrols a simulated host and has the page see it as connected. */
async function connectedHost(page: Page): Promise<string> {
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/nodes/new");
  await page.getByLabel("顯示名稱").fill(`admin-${randomBytes(3).toString("hex")}`);
  await page.getByRole("button", { name: "產生註冊碼" }).click();
  const command = page.getByLabel("註冊指令");
  await expect(command).toBeVisible();
  const code = /HZX-[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}/.exec((await command.textContent()) ?? "")![0];
  expect((await enrollAs(fakeHost(), code)).status).toBe(202);
  await page.getByRole("button", { name: "是這台，加入" }).click();
  await page.getByRole("link", { name: "查看這台主機" }).click();
  await page.waitForURL(/\/nodes\/[^/]+$/);
  const id = decodeURIComponent(new URL(page.url()).pathname.split("/")[2]!);
  for (const path of [`**/management/v1/nodes/${id}`, "**/management/v1/nodes?*", "**/management/v1/nodes"])
    await page.route(path, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      // When the page moves on while an answer is on its way, that answer is gone and nobody waits for it.
      const text = await res.text().catch((e: Error) => {
        if (e.message.includes("disposed")) return null;
        throw e;
      });
      if (text === null) return route.abort();
      await route.fulfill({
        response: res,
        json: JSON.parse(
          text.replace(/"connection":\{"state":"[a-z_-]+"/g, `"connection":{"state":"online"`),
        ) as unknown,
      });
    });
  return id;
}

/** Answers every new plan with `over`, keeping the parameters it was asked with. */
async function plansAre(page: Page, over: () => Record<string, unknown>) {
  await page.route("**/management/v1/change-plans/p1/withdraw", (r) => r.fulfill({ json: { plan: {} } }));
  await page.route("**/management/v1/change-plans", (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    const { kind, params } = r.request().postDataJSON() as { kind: string; params: object };
    return r.fulfill({
      status: 201,
      json: {
        plan: {
          id: "p1",
          digest: "sha256:1",
          kind,
          params,
          state: "awaiting_approval",
          approval: { required: true, ownerRequired: false, autoApproved: false, action: "host:write" },
          affected: [],
          changes: [],
          checks: [],
          ...over(),
        },
      },
    });
  });
}

const proc = (pid: number, name: string, over: Record<string, unknown> = {}) => ({
  process: { pid, startTicks: pid * 10, bootId: BOOT },
  parentPid: 1,
  name,
  uid: 1000,
  user: "shop",
  startedAt: NOW,
  cpuPercent: 1.2,
  memoryBytes: 48_000_000,
  state: "S",
  nice: 0,
  threads: 1,
  unit: null,
  containerId: null,
  protection: null,
  ...over,
});
const account = (name: string, uid: number, over: Record<string, unknown> = {}) => ({
  name,
  uid,
  gid: uid,
  fullName: "",
  groups: [name],
  home: `/home/${name}`,
  shell: "/bin/bash",
  loginShell: true,
  password: "set",
  expired: false,
  sshKeys: 0,
  sudo: [],
  reachesRoot: false,
  lastLogin: null,
  protection: null,
  ...over,
});
const RULE = { file: "/etc/sudoers", all: true, noPassword: false };

test("processes on the host page: the list, a locked menu, ending one and its priority", async ({
  page,
  browserName,
}) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  const id = await connectedHost(page);
  await page.route(`**/management/v1/nodes/${id}/processes`, (r) =>
    r.fulfill({
      json: {
        report: {
          collectedAt: NOW,
          processes: [
            proc(4120, "node server.js", { cpuPercent: 38, memoryBytes: 1.7e9, unit: "shop.service" }),
            proc(911, "postgres", { cpuPercent: 9, memoryBytes: 3.3e9, user: "postgres", nice: 5 }),
            proc(7001, LONG, { containerId: "0123456789abcdef0123" }),
            proc(6666, HOSTILE),
            proc(1, "systemd", { protection: "init", user: "root" }),
            proc(9000, "just-started", { cpuPercent: null, user: null, uid: null }),
          ],
          skipped: 0,
          kernelThreads: 143,
        },
        error: null,
      },
    }),
  );
  await plansAre(page, () => ({
    affected: [{ name: "shop.service" }],
    changes: [{ path: "process", op: "change", before: "node server.js", after: "terminate" }],
    checks: [{ id: "service-restarts-it", status: "warning", evidence: ["shop.service"] }],
  }));

  await page.goto(`/nodes/${id}/system`);
  await page.getByRole("navigation", { name: "系統分類" }).getByRole("link", { name: "程序" }).click();
  await expect(page.getByRole("row").nth(1)).toContainText("node server.js");
  await scanScreen(page, errors, "processes");

  await page.getByRole("button", { name: "systemd (PID 1) 的更多操作" }).click();
  await expect(page.getByRole("menuitem", { name: "結束程序" })).toBeDisabled();
  await expect(page.getByText("主機要靠這個程序運作，不能動").first()).toBeVisible();
  await scanScreen(page, errors, "process-menu");
  await page.keyboard.press("Escape");

  // With the keyboard alone, from the search box to the confirmation.
  await page.getByLabel("搜尋程序").focus();
  await tabTo(
    page,
    page.getByRole("button", { name: "node server.js (PID 4120) 的更多操作" }),
    browserName,
    "the menu",
  );
  await page.keyboard.press("Enter");
  const end = page.getByRole("menuitem", { name: "結束程序" });
  await expect(end).toBeVisible();
  for (let i = 0; i < 10 && !(await end.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "結束 node server.js (PID 4120)？" });
  await expect(dialog.getByText(/服務可能會再啟動它/)).toBeVisible();
  await tabTo(page, dialog.getByRole("button", { name: "結束程序" }), browserName, "the button that ends it");
  await expectFocusRing(page, "end the process");
  await scanScreen(page, errors, "process-end");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "postgres (PID 911) 的更多操作" }).click();
  await page.getByRole("menuitem", { name: "強制結束" }).click();
  await expect(page.getByRole("button", { name: "先請它自己結束" })).toBeVisible();
  await scanScreen(page, errors, "process-kill");
  await page.getByRole("button", { name: "先請它自己結束" }).click();
  await expect(page.getByRole("dialog", { name: "結束 postgres (PID 911)？" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "postgres (PID 911) 的更多操作" }).click();
  await page.getByRole("menuitem", { name: "調整優先順序" }).click();
  await page.getByRole("spinbutton").fill("40");
  await expect(page.getByText("請填 -20 到 19 的整數")).toBeVisible();
  await scanScreen(page, errors, "process-priority");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "不儲存，關閉" }).click();

  // The confirmation shows the same name as the list: as text, with the character that would reorder it marked.
  await page.getByRole("button", { name: /<img src=x .*的更多操作/ }).click();
  await page.getByRole("menuitem", { name: "結束程序" }).click();
  const hostile = page.getByRole("dialog", { name: /結束 <img src=x .*⟨U\+202E⟩txt \(PID 6666\)/ });
  await expect(hostile.getByText(/請 <img src=x .*⟨U\+202E⟩txt/)).toBeVisible();
  expect(await page.evaluate(() => document.body.innerText.includes("\u202e"))).toBe(false);
  expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined();
  await scanScreen(page, errors, "process-hostile");
});

test("users on the host page: the list, a new one, a password, groups and deleting", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  const id = await connectedHost(page);
  await page.route(`**/management/v1/nodes/${id}/accounts`, (r) =>
    r.fulfill({
      json: {
        report: {
          collectedAt: NOW,
          accounts: [
            account("root", 0, { protection: "root", sudo: [RULE], password: "locked", sshKeys: 1 }),
            account("tim", 1000, {
              fullName: "Tim",
              groups: ["sudo", "tim"],
              sudo: [RULE],
              sshKeys: 2,
              lastLogin: NOW,
            }),
            account("deploy", 1001, { sshKeys: 1, password: "none" }),
            account("old-colleague-with-a-long-name", 1002, { expired: true, password: "locked" }),
            account("www-data", 33, { protection: "system", loginShell: false }),
          ],
          groups: [
            { name: "sudo", gid: 27, members: ["tim"], givesRoot: true },
            ...["deploy", "tim", "adm", "audio", "cdrom", "dialout", "games", "plugdev", "video"].map((name, i) => ({
              name,
              gid: 1001 - i,
              members: [],
              givesRoot: false,
            })),
          ],
          shells: ["/bin/sh", "/bin/bash"],
          sudoUnavailable: null,
          lastLoginUnavailable: null,
        },
        error: null,
      },
    }),
  );
  await page.route(`**/management/v1/nodes/${id}/accounts/*/password-drafts`, (r) =>
    r.fulfill({ status: 201, json: { draft: "d1" } }),
  );
  await plansAre(page, () => ({
    affected: [{ name: "shop.service" }],
    checks: [
      { id: "services-use-it", status: "warning", evidence: ["shop.service"] },
      { id: "home-is-lost", status: "warning", evidence: ["/home/deploy"] },
      { id: "files-stay", status: "warning", evidence: ["/srv (210)", "/var (4)"] },
      { id: "way-in", status: "pass" },
    ],
  }));
  const choose = async (name: string, action: string) => {
    await page.getByRole("button", { name: `${name} 的更多操作` }).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };

  await page.goto(`/nodes/${id}/system`);
  await page.getByRole("navigation", { name: "系統分類" }).getByRole("link", { name: "使用者" }).click();
  await expect(page.getByRole("row").nth(1)).toContainText("deploy");
  await scanScreen(page, errors, "accounts");
  await page.getByRole("button", { name: "tim 的更多操作" }).click();
  await expect(page.getByRole("menuitem", { name: "取消 sudo" })).toBeDisabled();
  await scanScreen(page, errors, "account-menu");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "新增使用者" }).click();
  await page.getByRole("dialog").getByLabel(/^帳號/).fill("Ci");
  await expect(page.getByText(/開頭不能是數字/)).toBeVisible();
  await scanScreen(page, errors, "account-new");
  await page.getByRole("dialog").getByLabel(/^帳號/).fill("");
  await page.getByRole("button", { name: "取消" }).click();

  await choose("deploy", "換密碼");
  await page.getByLabel(/新密碼/).fill("correct horse");
  await page.getByLabel("再輸入一次").fill("another");
  await scanScreen(page, errors, "account-password");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "不儲存，關閉" }).click();

  await choose("deploy", "刪除");
  await page.getByRole("checkbox", { name: "連同家目錄一起刪除" }).check();
  await scanScreen(page, errors, "account-delete-form");
  await page.getByRole("button", { name: "下一步" }).click();
  await expect(page.getByText(/刪掉之後無法啟動/)).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button", { name: "刪除" })).toBeDisabled();
  await scanScreen(page, errors, "account-delete");
});

test("on a real host: add a user, change it, end its program and delete it", async ({ page }) => {
  test.skip(!MACHINE || !haveHostBinaries, "set HAZELMINX_E2E_UNITS_MACHINE, _AGENT_BIN and _PRIVILEGED_BIN");
  test.setTimeout(300_000);
  const on = (script: string) => onMachine(MACHINE!, script);
  const user = `hzx-${randomBytes(3).toString("hex")}`;
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = `admin-${Date.now().toString(36)}`;
  await addMachine(page, MACHINE!, name);
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  try {
    const nodes = (await call(owner, "GET", `/nodes?q=${name}`)) as { items: { id: string; name: string }[] };
    const id = nodes.items.find((n) => n.name === name)!.id;
    const online = async () =>
      ((await call(owner, "GET", `/nodes/${id}`)) as { node: { connection: { state: string } } }).node.connection.state;
    await expect.poll(online, { timeout: 60_000 }).toBe("online");
    /** Runs the confirmation that is open and waits for its job. */
    const run = async (action: string) => {
      const go = page.getByRole("dialog").getByRole("button", { name: action, exact: true });
      await expect(go).toBeEnabled({ timeout: 40_000 });
      await go.click();
      const sent = page.getByRole("dialog", { name: `已送出：${action}` });
      const href = await sent.getByRole("link", { name: "查看這個工作" }).getAttribute("href");
      const job = decodeURIComponent(href!.split("job=").pop()!);
      const state = async () => ((await call(owner, "GET", `/jobs/${job}`)) as { job: { state: string } }).job.state;
      await expect.poll(state, { timeout: 90_000 }).toMatch(/^(succeeded|failed|needs_attention|rolled_back)$/);
      expect(await state(), action).toBe("succeeded");
      await sent.getByRole("button", { name: "完成" }).click();
      await page.reload();
    };
    const choose = async (row: string | RegExp, action: string) => {
      await page.getByRole("button", { name: typeof row === "string" ? `${row} 的更多操作` : row }).click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    };
    const next = () => page.getByRole("button", { name: "下一步" }).click();

    await page.goto(`/nodes/${id}/system/accounts`);
    await page.getByRole("button", { name: "新增使用者" }).click({ timeout: 40_000 });
    await page.getByRole("dialog").getByLabel(/^帳號/).fill(user);
    await next();
    await run("新增使用者");
    expect(on(`getent passwd ${user}`)).toContain(`/home/${user}:/bin/bash`);

    await choose(user, "換密碼");
    await page.getByLabel(/新密碼/).fill("correct horse battery");
    await page.getByLabel("再輸入一次").fill("correct horse battery");
    await next();
    await run("換密碼");
    expect(on(`getent shadow ${user} | cut -d: -f2 | cut -c1`).trim()).toBe("$");

    await choose(user, "允許 sudo");
    await run("允許 sudo");
    expect(on(`sudo -l -U ${user}`)).toMatch(/\(ALL/);
    // Nobody else on the machine can log in and become root, so taking it away would lock everybody out.
    await choose(user, "取消 sudo");
    await expect(page.getByText(/只剩這個帳號能登入並取得最高權限/)).toBeVisible({ timeout: 40_000 });
    await expect(page.getByRole("dialog").getByRole("button", { name: "取消 sudo" })).toBeDisabled();
    await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
    on("echo root:another-way-in-4321 | chpasswd");
    await choose(user, "取消 sudo");
    await run("取消 sudo");

    // A program of the account stands in the way of deleting it, and is ended from the process list.
    on(`setsid runuser -u ${user} -- sleep 4321 >/dev/null 2>&1 < /dev/null &`);
    await expect.poll(() => on(`pgrep -u ${user} -x sleep || true`).trim()).not.toBe("");
    await choose(user, "刪除");
    await page.getByRole("checkbox", { name: "連同家目錄一起刪除" }).check();
    await next();
    await expect(page.getByText(/還有程式用這個帳號執行/)).toBeVisible({ timeout: 40_000 });
    await expect(page.getByRole("dialog").getByRole("button", { name: "刪除" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "不儲存，關閉" }).click();
    await page.goto(`/nodes/${id}/system/processes?q=${user}`);
    await choose(/^sleep.* 的更多操作$/, "結束程序");
    await run("結束程序");
    expect(on(`pgrep -u ${user} -x sleep || true`).trim()).toBe("");

    await page.goto(`/nodes/${id}/system/accounts`);
    await choose(user, "刪除");
    await page.getByRole("checkbox", { name: "連同家目錄一起刪除" }).check();
    await next();
    await page.getByLabel(`輸入 ${user} 確認`).fill(user);
    await run("刪除");
    expect(on(`getent passwd ${user} || echo gone; ls -d /home/${user} 2>/dev/null || echo no-home`)).toMatch(
      /gone\s+no-home/,
    );
  } finally {
    on(
      `pkill -u ${user}; userdel -r ${user} 2>/dev/null; rm -f /etc/sudoers.d/90-hazelminx-${user}; passwd -l root; true`,
    );
    await owner.dispose();
  }
});
