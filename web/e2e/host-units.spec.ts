import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { expect, request, test, type Page } from "@playwright/test";
import { BASE_URL, call, E2E_DIR, enrollAs, fakeHost, OWNER_STATE } from "./core";
import { addMachine, haveHostBinaries, onMachine } from "./machine";
import { expectFocusRing, tabTo } from "./keyboard";
import { scanIssues, seedPrefs, watchErrors } from "./scan";

/**
 * The host page's 系統 tab (ticket 022.4). The first test replaces Core's replies about units, because the
 * simulated host has no agent, and scans every screen of the tab in both themes and widths. The second runs
 * the whole flow on a real systemd host, when these are set (see host-power.spec.ts for how to get them):
 *
 *   HAZELMINX_E2E_UNITS_MACHINE, HAZELMINX_E2E_AGENT_BIN, HAZELMINX_E2E_PRIVILEGED_BIN
 *   and HAZELMINX_E2E_AGENT_ADDR=0.0.0.0:19891
 */
const MACHINE = process.env.HAZELMINX_E2E_UNITS_MACHINE;
const SHOTS = join(E2E_DIR, "shots");
const NOW = new Date().toISOString();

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
    await page.waitForFunction(() =>
      document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
    );
    await page.screenshot({ path: join(SHOTS, `units-${label}-${width}-${mode}.png`) });
    expect(await scanIssues(page), `${label} @${width} ${mode}`).toEqual([]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-mode", "dark"));
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(errors, `${label}: page and console errors`).toEqual([]);
}

const unit = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  description: `${name} description`,
  loadState: "loaded",
  activeState: "active",
  subState: "running",
  unitFileState: "enabled",
  canStart: true,
  canStop: true,
  canReload: false,
  nextRun: null,
  lastRun: null,
  triggers: [],
  triggeredBy: [],
  ...over,
});
const UNITS = [
  unit("nginx.service", { description: "A high performance web server and a reverse proxy server", canReload: true }),
  unit("postfix.service", {
    description: "Postfix Mail Transport Agent",
    activeState: "failed",
    subState: "failed",
  }),
  unit("bluetooth.service", { activeState: "inactive", subState: "dead", unitFileState: "disabled" }),
  unit("logrotate.timer", {
    subState: "waiting",
    nextRun: "Fri 2026-11-13 00:00:00 UTC",
    triggers: ["logrotate.service"],
  }),
  unit("systemd-udevd.service", { unitFileState: "static", canStop: false }),
  unit("a-very-long-unit-name-without-any-break-that-a-package-could-install@instance-0123456789.service"),
];
const OWN = "/etc/systemd/system/nginx.service.d/90-hazelminx.conf";
const config = (content: string, sha256: string) => ({
  collectedAt: NOW,
  unit: "nginx.service",
  files: [
    {
      path: "/lib/systemd/system/nginx.service",
      sha256: "a",
      content: "[Unit]\nDescription=nginx\n\n[Service]\nExecStart=/usr/sbin/nginx -g 'daemon on; master_process on;'\n",
    },
  ],
  ownPath: OWN,
  own: { path: OWN, sha256, content },
  needsReload: false,
  refusal: null,
});

test("services on the host page: the list, an action, the settings and a conflict", async ({ page, browserName }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = `units-${randomBytes(3).toString("hex")}`;
  await page.goto("/nodes/new");
  await page.getByLabel("顯示名稱").fill(name);
  await page.getByRole("button", { name: "產生註冊碼" }).click();
  const command = page.getByLabel("註冊指令");
  await expect(command).toBeVisible();
  const code = /HZX-[0-9A-Z]{4}(?:-[0-9A-Z]{4}){3}/.exec((await command.textContent()) ?? "")![0];
  expect((await enrollAs(fakeHost(), code)).status).toBe(202);
  await page.getByRole("button", { name: "是這台，加入" }).click();
  await page.getByRole("link", { name: "查看這台主機" }).click();
  await page.waitForURL(/\/nodes\/[^/]+$/);
  const id = decodeURIComponent(new URL(page.url()).pathname.split("/")[2]!);

  // The menu needs a connected host.
  for (const path of [`**/management/v1/nodes/${id}`, "**/management/v1/nodes?*", "**/management/v1/nodes"])
    await page.route(path, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      // The list is read again and again. When the page moves on while an answer is on its way, that answer is
      // gone and nobody waits for it; any other failure still fails the test.
      const text = await res.text().catch((e: Error) => {
        if (e.message.includes("disposed")) return null;
        throw e;
      });
      if (text === null) return route.abort();
      const body = JSON.parse(
        text.replace(/"connection":\{"state":"[a-z_-]+"/g, `"connection":{"state":"online"`),
      ) as unknown;
      await route.fulfill({ response: res, json: body });
    });
  const report = (units: unknown[], dependencies: unknown = null) => ({
    report: { collectedAt: NOW, units, skipped: 0, dependencies },
    error: null,
  });
  let conflict = false;
  let configPlan = false;
  await page.route(`**/management/v1/nodes/${id}/units`, (r) => r.fulfill({ json: report(UNITS) }));
  await page.route(`**/management/v1/nodes/${id}/units/*`, (r) => {
    const asked = decodeURIComponent(new URL(r.request().url()).pathname.split("/").pop()!);
    return r.fulfill({
      json: report([UNITS.find((u) => u.name === asked)], {
        fragmentPath: "/lib/systemd/system/nginx.service",
        dropInPaths: [OWN],
        requires: ["network.target", "sysinit.target"],
        wants: ["network-online.target"],
        requiredBy: ["php8.4-fpm.service"],
        wantedBy: ["multi-user.target"],
        alsoStops: ["php8.4-fpm.service"],
        carriesPlatform: false,
      }),
    });
  });
  await page.route(`**/management/v1/nodes/${id}/units/nginx.service/config`, (r) =>
    r.fulfill({ json: { config: config("[Service]\nNice=5\n", "b"), error: null } }),
  );
  await page.route(`**/management/v1/nodes/${id}/units/nginx.service/config/drafts`, (r) => {
    configPlan = true;
    return conflict
      ? r.fulfill({
          status: 409,
          json: {
            code: "VERSION_MISMATCH",
            message: "changed",
            correlationId: "c",
            details: { current: config("[Service]\nNice=-5\nMemoryMax=2G\n", "z") },
          },
        })
      : r.fulfill({ status: 201, json: { draft: "d1" } });
  });
  await page.route("**/management/v1/change-plans", (r) =>
    r.request().method() !== "POST"
      ? r.fallback()
      : r.fulfill({
          status: 201,
          json: {
            plan: {
              id: "p1",
              digest: "sha256:1",
              kind: configPlan ? "host.unit-config" : "host.unit",
              state: "awaiting_approval",
              params: { nodeId: id, unit: "nginx.service" },
              approval: { required: true, ownerRequired: configPlan, autoApproved: false, action: "host:write" },
              affected: [],
              changes: [
                { path: OWN, op: "change", secret: true },
                { path: "[Service] Nice", op: "remove", before: "Nice=5" },
                { path: "[Service] Nice", op: "add", after: "Nice=10" },
                { path: "[Service] Environment DB_PASSWORD", op: "add", secret: true },
              ],
              checks: [
                { id: "runs-programs", status: "high_risk", title: "runs-programs" },
                { id: "takes-effect-later", status: "warning", title: "takes-effect-later" },
              ],
            },
          },
        }),
  );
  await page.route("**/management/v1/change-plans/p1/withdraw", (r) => r.fulfill({ json: { plan: {} } }));

  await page.goto(`/nodes/${id}`);
  await page.getByRole("navigation", { name: "主機分頁" }).getByRole("link", { name: "系統" }).click();
  await expect(page).toHaveURL(/\/system$/);
  await expect(page.getByRole("button", { name: "nginx", exact: true })).toBeVisible();
  await expect(page.getByRole("row").nth(1)).toContainText("postfix");
  await scanScreen(page, errors, "list");

  // An action the unit does not support stays in the menu, with the reason.
  await page.getByRole("button", { name: "systemd-udevd 的更多操作" }).click();
  await expect(page.getByRole("menuitem", { name: "停止" })).toBeDisabled();
  await expect(page.getByText("systemd 不允許手動停止這個服務").first()).toBeVisible();
  await scanScreen(page, errors, "menu");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "nginx", exact: true }).click();
  const details = page.getByRole("dialog", { name: "nginx" });
  await expect(details.getByText("sysinit.target")).toBeVisible();
  await scanScreen(page, errors, "details");
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);

  const choose = async (action: string) => {
    await page.getByRole("button", { name: "nginx 的更多操作" }).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await choose("停止");
  const stop = page.getByRole("dialog", { name: "停止：nginx？" });
  await expect(stop.getByText("php8.4-fpm")).toBeVisible();
  await scanScreen(page, errors, "stop");
  await stop.getByRole("button", { name: "取消" }).click();

  await choose("改設定檔");
  const editor = page.getByRole("dialog", { name: "nginx 的設定" });
  const area = editor.getByLabel(/你加的設定/);
  await expect(area).toHaveValue("[Service]\nNice=5\n");
  await area.fill("[Service]\nNice=10\nEnvironment=DB_PASSWORD=hunter2\n");
  await scanScreen(page, errors, "editor");
  await editor.getByRole("button", { name: "看差異" }).click();
  const review = page.getByRole("dialog", { name: "套用到 nginx？" });
  await expect(review.getByText("Nice=10")).toBeVisible();
  await expect(review).not.toContainText("hunter2");
  await scanScreen(page, errors, "review");
  await review.getByRole("button", { name: "回去改" }).click();

  conflict = true;
  await editor.getByRole("button", { name: "看差異" }).click();
  await expect(editor.getByLabel("目前的版本")).toContainText("MemoryMax=2G");
  // The browser logs the 409 itself.
  errors.splice(0, errors.length, ...errors.filter((e) => !e.includes("status of 409")));
  await scanScreen(page, errors, "conflict");
  await editor.getByRole("button", { name: "放棄修改" }).click();
  await expect(editor).toHaveCount(0);

  // The same with the keyboard alone, from the search box to the difference and back.
  conflict = false;
  await page.getByLabel("搜尋服務").focus();
  await tabTo(page, page.getByRole("button", { name: "nginx 的更多操作" }), browserName, "to the menu");
  await page.keyboard.press("Enter");
  const settings = page.getByRole("menuitem", { name: "改設定檔" });
  await expect(settings).toBeVisible();
  for (let i = 0; i < 10 && !(await settings.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press("ArrowDown");
  await expect(settings).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(area).toHaveValue("[Service]\nNice=5\n");
  await tabTo(page, area, browserName, "to the settings");
  await page.keyboard.type("# typed\n");
  await tabTo(page, editor.getByRole("button", { name: "看差異" }), browserName, "to the difference");
  await page.keyboard.press("Enter");
  await tabTo(page, review.getByRole("button", { name: "套用" }), browserName, "to apply");
  await expectFocusRing(page, "apply");
  await tabTo(page, review.getByRole("button", { name: "回去改" }), browserName, "back to the text");
  await page.keyboard.press("Enter");
  await expect(area).toHaveValue(/# typed/);
});

test("on a real host: restart, change settings, a broken change and a concurrent one", async ({ page }) => {
  test.skip(!MACHINE || !haveHostBinaries, "set HAZELMINX_E2E_UNITS_MACHINE, _AGENT_BIN and _PRIVILEGED_BIN");
  test.setTimeout(600_000);
  const orb = (script: string) => onMachine(MACHINE!, script);
  const own = "/etc/systemd/system/hzx-e2e-web.service.d/90-hazelminx.conf";
  orb(`rm -rf /etc/systemd/system/hzx-e2e-*
printf '[Unit]\\nDescription=e2e web\\n[Service]\\nExecStart=/bin/sleep infinity\\n[Install]\\nWantedBy=multi-user.target\\n' > /etc/systemd/system/hzx-e2e-web.service
printf '[Unit]\\nDescription=e2e dependent\\nRequires=hzx-e2e-web.service\\nAfter=hzx-e2e-web.service\\n[Service]\\nExecStart=/bin/sleep infinity\\n' > /etc/systemd/system/hzx-e2e-dep.service
systemctl daemon-reload && systemctl restart hzx-e2e-web hzx-e2e-dep`);
  const show = (property: string) => orb(`systemctl show -P ${property} hzx-e2e-web.service`).trim();

  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = `units-${Date.now().toString(36)}`;
  await addMachine(page, MACHINE!, name);
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  try {
    const nodes = (await call(owner, "GET", `/nodes?q=${name}`)) as { items: { id: string; name: string }[] };
    const id = nodes.items.find((n) => n.name === name)!.id;
    const online = async () =>
      ((await call(owner, "GET", `/nodes/${id}`)) as { node: { connection: { state: string } } }).node.connection.state;
    await expect.poll(online, { timeout: 60_000 }).toBe("online");
    const finished = async (jobId: string) => {
      const read = async () => ((await call(owner, "GET", `/jobs/${jobId}`)) as { job: { state: string } }).job;
      await expect
        .poll(async () => (await read()).state, { timeout: 120_000 })
        .toMatch(/^(succeeded|failed|needs_attention|rolled_back)$/);
      return read();
    };
    const followed = async (title: string) => {
      const sent = page.getByRole("dialog", { name: title });
      const href = await sent.getByRole("link", { name: "查看這個工作" }).getAttribute("href");
      return finished(decodeURIComponent(href!.split("/").pop()!));
    };
    const choose = async (action: string) => {
      await page.getByRole("button", { name: "hzx-e2e-web 的更多操作" }).click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    };

    await page.goto(`/nodes/${id}/system`);
    await page.getByLabel("搜尋服務").fill("hzx-e2e");
    await expect(page.getByRole("button", { name: "hzx-e2e-web", exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/顯示 2 個，共 2 個/)).toBeVisible();

    const pid = show("MainPID");
    await choose("重啟");
    const restart = page.getByRole("dialog", { name: "重啟：hzx-e2e-web？" });
    await expect(restart.getByText("hzx-e2e-dep")).toBeVisible();
    await restart.getByRole("button", { name: "重啟" }).click();
    expect((await followed("已送出重啟：hzx-e2e-web")).state).toBe("succeeded");
    expect(show("MainPID")).not.toBe(pid);
    await page.getByRole("button", { name: "完成" }).click();

    const editor = page.getByRole("dialog", { name: "hzx-e2e-web 的設定" });
    const review = page.getByRole("dialog", { name: "套用到 hzx-e2e-web？" });
    const area = editor.getByLabel(/你加的設定/);
    const write = async (text: string) => {
      await choose("改設定檔");
      await area.fill(text);
      await editor.getByRole("button", { name: "看差異" }).click();
    };
    const good = "[Service]\nNice=7\nEnvironment=DB_PASSWORD=hunter2\n";
    await write(good);
    await expect(review.getByText("Nice=7")).toBeVisible();
    await expect(review).not.toContainText("hunter2");
    await review.getByRole("button", { name: "套用" }).click();
    expect((await followed("已送出設定：hzx-e2e-web")).state).toBe("succeeded");
    expect(orb(`cat ${own}`)).toBe(good);
    expect(show("Nice")).toBe("7");
    await expect(page.getByText("原本沒有這份設定，所以沒有備份。")).toBeVisible();
    await page.getByRole("button", { name: "完成" }).click();

    // A misspelt setting is refused by the host's own check, and the file stays as it was.
    await write("[Service]\nNise=7\n");
    await review.getByRole("button", { name: "套用" }).click();
    const refused = await followed("已送出設定：hzx-e2e-web");
    expect(refused.state).toBe("failed");
    const said = page.getByRole("dialog", { name: "已送出設定：hzx-e2e-web" });
    await expect(said).toContainText("Unknown key 'Nise'");
    await expect(said).not.toContainText("some changes remain");
    await page.screenshot({ path: "test-results/units-refused.png" });
    expect(orb(`cat ${own}`)).toBe(good);
    await page.getByRole("button", { name: "完成" }).click();

    // Someone edits the file on the host while the editor is open: both versions show, theirs stays.
    await choose("改設定檔");
    await expect(area).toHaveValue(good);
    orb(`printf '[Service]\\nNice=3\\n' > ${own}`);
    await area.fill("[Service]\nNice=9\n");
    await editor.getByRole("button", { name: "看差異" }).click();
    await expect(editor.getByLabel("目前的版本")).toContainText("Nice=3");
    await expect(editor.getByLabel("你的版本")).toContainText("Nice=9");
    expect(orb(`cat ${own}`)).toBe("[Service]\nNice=3\n");
    await editor.getByRole("button", { name: "載入目前版本再改" }).click();
    await expect(area).toHaveValue("[Service]\nNice=3\n");

    // Removing it says where the replaced file is kept, and that file has the replaced text.
    await editor.getByRole("button", { name: "移除設定" }).click();
    await review.getByRole("button", { name: "移除設定" }).click();
    expect((await followed("已送出設定：hzx-e2e-web")).state).toBe("succeeded");
    const kept = page.getByText(/舊的內容備份在主機的/);
    await expect(kept).toBeVisible();
    const path = (await kept.locator(".hx-mono").textContent())!.trim();
    expect(orb(`cat '${path}'`)).toBe("[Service]\nNice=3\n");
    expect(orb(`test -e ${own} && echo there || echo gone`).trim()).toBe("gone");
    await call(owner, "POST", `/nodes/${id}/remove`, { mode: "unmanage" }).catch(() => undefined);
  } finally {
    await owner.dispose();
  }
});
