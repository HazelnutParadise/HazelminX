import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { expect, request, test, type Page } from "@playwright/test";
import { BASE_URL, call, E2E_DIR, enrollAs, fakeHost, OWNER_STATE } from "./core";
import { expectFocusRing, tabTo } from "./keyboard";
import { addMachine, haveHostBinaries, onMachine } from "./machine";
import { scanIssues, seedPrefs, settled, watchErrors } from "./scan";

/**
 * 更新 and a host's 套件 (ticket 021.4). The first two tests replace Core's replies about packages, because the
 * simulated host has no agent, and scan every screen in both themes and widths. The last installs and
 * removes a package on a real Debian or Ubuntu host, when these are set (see host-power.spec.ts):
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
    await settled(page);
    await page.screenshot({ path: join(SHOTS, `packages-${label}-${width}-${mode}.png`) });
    expect(await scanIssues(page), `${label} @${width} ${mode}`).toEqual([]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-mode", "dark"));
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(errors, `${label}: page and console errors`).toEqual([]);
}

const update = (name: string, security: boolean, reboot: boolean, current = "1.0-1", candidate = "1.0-2") => ({
  name,
  current,
  candidate,
  security,
  reboot,
  sources: [],
});
const LONG = "a-very-long-package-name-without-any-break-that-a-repository-could-offer-0123456789";
const UPDATES = [
  update("openssl", true, false, "3.5.1-1", "3.5.1-1+deb13u1"),
  update("linux-image-arm64", true, true, "6.12.38-1", "6.12.41-1"),
  update("docker-ce", false, false, "5:29.0.1-1~debian.13~trixie", "5:29.0.2-1~debian.13~trixie"),
  update(LONG, false, false),
];
/** What a repository or a key could carry. It is shown as text and never runs. */
const HOSTILE = '<img src=x onerror="window.pwned=91234"> \u202Etxt';
const PRINT = "9DC858229FC7DD38854AE2D88D81803C0EBFCD88";

/** A host in Core's list whose packages, sources and plans are answered here instead of by an agent. */
async function fakePackages(page: Page) {
  page.setDefaultTimeout(10_000);
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = `pkg-${randomBytes(3).toString("hex")}`;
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
  await page.goto("/legal");

  // Three hosts made from the real one: connected with a window, connected without, and gone.
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  const real = ((await call(owner, "GET", `/nodes/${id}`)) as { node: Record<string, unknown> }).node;
  await owner.dispose();
  const host = (over: Record<string, unknown>, state: string) => ({
    ...real,
    connection: { ...(real.connection as object), state },
    ...over,
  });
  const window = { days: [0, 1, 2, 3, 4, 5, 6], start: "03:00", end: "05:00", timeZone: "Asia/Taipei" };
  const nodes = [
    host({ name: "hazel-tw-01", maintenanceWindow: window }, "online"),
    host({ id: "node-db", name: "hazel-db-01", maintenanceWindow: null }, "online"),
    host({ id: "node-gone", name: "hazel-jp-01" }, "offline"),
  ];
  await page.route(/\/management\/v1\/nodes(\?.*)?$/, (r) =>
    r.fulfill({
      json: {
        items: nodes,
        page: {
          limit: 200,
          queryCap: 10000,
          timeoutSeconds: 10,
          total: nodes.length,
          capped: false,
          timedOut: false,
          sort: "name",
        },
      },
    }),
  );
  await page.route(`**/management/v1/nodes/${id}`, (r) => r.fulfill({ json: { node: nodes[0] } }));
  const answer = (report: object) => ({ report: { collectedAt: NOW, manager: "apt", ...report }, error: null });
  await page.route("**/management/v1/nodes/*/packages/updates", (r) =>
    r.fulfill({
      json: answer({
        listsRefreshedAt: NOW,
        updates: r.request().url().includes("node-db") ? UPDATES.slice(0, 2) : UPDATES,
      }),
    }),
  );
  await page.route("**/management/v1/nodes/*/packages/search?*", (r) =>
    r.fulfill({
      json: answer({
        more: true,
        packages: [
          { name: "htop", summary: "interactive processes viewer", installed: null, candidate: "3.4.1-5" },
          { name: "openssl", summary: HOSTILE, installed: "3.5.1-1", candidate: "3.5.1-1+deb13u1" },
        ],
      }),
    }),
  );
  await page.route("**/management/v1/nodes/*/packages/sources", (r) =>
    r.fulfill({
      json: answer({
        sources: [
          { name: "Debian trixie main", url: "http://deb.debian.org/debian", file: "a", trust: "verified", own: null },
          { name: "old", url: "javascript:window.pwned=91234", file: "b", trust: "unverified", own: null },
          {
            name: "Docker",
            url: "https://download.docker.com/linux/debian",
            file: "c",
            trust: "verified",
            own: { name: "docker", digest: "d" },
          },
        ],
      }),
    }),
  );
  await page.route("**/management/v1/nodes/*/packages/source-key", (r) =>
    r.fulfill({
      json: {
        key: "ARMORED",
        keys: [{ fingerprint: PRINT, users: ["Docker Release <docker@docker.com>", HOSTILE], expiresAt: null }],
      },
    }),
  );
  let made = 0;
  await page.route("**/management/v1/change-plans", (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    const { kind, params } = r.request().postDataJSON() as {
      kind: string;
      params: { when?: string; op?: string; change?: { op: string; names?: string[] } };
    };
    const names = params.change?.names ?? UPDATES.filter((u) => u.security).map((u) => u.name);
    const source = kind === "host.package-source";
    const reboot = names.filter((n) => n.startsWith("linux"));
    return r.fulfill({
      status: 201,
      json: {
        plan: {
          id: `p${++made}`,
          digest: "sha256:1",
          kind,
          state: "awaiting_approval",
          params,
          approval: { required: true, ownerRequired: false, autoApproved: false, action: "host:write" },
          affected: names.includes("openssl") ? [{ key: "nginx.service", name: "nginx.service", kind: "service" }] : [],
          schedule: params.when ? { notBefore: "2026-12-27T19:00:00Z", deadline: "2026-12-27T21:00:00Z" } : null,
          changes: source
            ? [
                { path: "address", op: "add", after: "https://download.docker.com/linux/debian" },
                { path: "signing-key", op: "add", after: PRINT },
              ]
            : names.map((path) => ({ path, op: "change", before: "1.0-1", after: "1.0-2" })),
          checks: source
            ? [{ id: "trusted-as-root", status: "warning", title: "trusted-as-root" }]
            : reboot.length
              ? [{ id: "restart-needed", status: "warning", title: "restart-needed", evidence: reboot }]
              : [],
        },
      },
    });
  });
  const withdrawn: string[] = [];
  await page.route("**/management/v1/change-plans/*/withdraw", (r) => {
    withdrawn.push(r.request().url());
    return r.fulfill({ json: { plan: {} } });
  });

  return { id, withdrawn, made: () => made };
}

test("更新: the advice, the list, the confirmations and the maintenance window", async ({ page, browserName }) => {
  test.setTimeout(240_000);
  const errors = watchErrors(page);
  const { withdrawn, made } = await fakePackages(page);
  await page.goto("/updates");
  await expect(page.getByRole("heading", { name: "2 個安全更新" })).toBeVisible();
  await expect(page.getByText(/hazel-jp-01 沒有回應，先跳過/)).toBeVisible();
  await scanScreen(page, errors, "updates");
  await page.getByRole("button", { name: "依主機看" }).click();
  await scanScreen(page, errors, "by-host");
  await page.getByRole("button", { name: "依套件看" }).click();
  await page.getByRole("button", { name: "照建議安裝" }).click();
  const advice = page.getByRole("dialog", { name: "安裝 2 個安全更新？" });
  await expect(advice.getByText("不受影響")).toBeVisible();
  await expect(advice.getByText(/hazel-db-01 先不裝/)).toBeVisible();
  await scanScreen(page, errors, "advice");
  await advice.getByRole("button", { name: "取消" }).click();
  await expect(advice).toHaveCount(0);
  await expect.poll(() => withdrawn.length).toBe(made());
  await page.getByRole("button", { name: "全部現在裝" }).click();
  const everything = page.getByRole("dialog", { name: "2 個安全更新全部現在裝？" });
  await expect(everything.getByText("不受影響")).toBeVisible();
  await scanScreen(page, errors, "all-now");
  await everything.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "設定維護時段" }).click();
  const times = page.getByRole("dialog", { name: "維護時段" });
  await expect(times).toBeVisible();
  await scanScreen(page, errors, "window");
  await times.getByRole("button", { name: "取消" }).last().click();

  // The advice with the keyboard alone.
  await page.goto("/updates");
  const follow = page.getByRole("button", { name: "照建議安裝" });
  await expect(follow).toBeEnabled();
  await page.getByRole("button", { name: "重新檢查" }).focus();
  await tabTo(page, follow, browserName, "to the advice");
  await page.keyboard.press("Enter");
  await expect(advice.getByText("不受影響")).toBeVisible();
  await tabTo(page, advice.getByRole("button", { name: "照建議安裝" }), browserName, "to install");
  await expectFocusRing(page, "install");
  await page.keyboard.press("Escape");
  await expect(advice).toHaveCount(0);
});

test("a host's 套件: what can be updated, a search, the sources and adding one", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = watchErrors(page);
  const { id } = await fakePackages(page);
  await page.goto(`/nodes/${id}/system`);
  await page.getByRole("link", { name: "套件", exact: true }).click();
  await expect(page.getByRole("heading", { name: "可以更新" })).toBeVisible();
  await scanScreen(page, errors, "host");
  await page.getByLabel("搜尋套件").fill("htop");
  await expect(page.getByText("interactive processes viewer")).toBeVisible();
  await expect(page.getByText(/<img src=x onerror=/)).toBeVisible();
  await scanScreen(page, errors, "search");
  await page.getByRole("button", { name: "套件來源" }).click();
  await expect(page.getByText("沒有有效的簽章")).toBeVisible();
  await scanScreen(page, errors, "sources");
  await page.getByRole("button", { name: "新增來源" }).click();
  const form = page.getByRole("dialog", { name: "新增來源" });
  await form.getByLabel("名稱", { exact: true }).fill("docker2");
  await form.getByLabel("網址", { exact: true }).fill("https://download.docker.com/linux/debian");
  await form.getByLabel("發行版代號").fill("trixie");
  await form.getByLabel("簽章金鑰").fill("https://download.docker.com/linux/debian/gpg");
  await scanScreen(page, errors, "source-form");
  await form.getByRole("button", { name: "檢查金鑰" }).click();
  const trust = page.getByRole("dialog", { name: "信任來源 docker2？" });
  await expect(trust.getByText("9DC8 5822 9FC7 DD38 854A E2D8 8D81 803C 0EBF CD88")).toBeVisible();
  await expect(trust.getByText(/<img src=x onerror=/)).toBeVisible();
  expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined();
  await scanScreen(page, errors, "source-review");
  await trust.getByRole("button", { name: "回去改" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "不儲存，關閉" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("on a real host: find, install and remove a package, with the package manager's own output", async ({ page }) => {
  test.skip(!MACHINE || !haveHostBinaries, "set HAZELMINX_E2E_UNITS_MACHINE, _AGENT_BIN and _PRIVILEGED_BIN");
  test.setTimeout(600_000);
  const orb = (script: string) => onMachine(MACHINE!, script);
  orb("apt-get -qq update && apt-get -qq -y purge hello >/dev/null 2>&1 || true");
  const status = () => orb("dpkg-query -W -f '${db:Status-Status}' hello 2>/dev/null || true").trim();
  expect(status()).not.toBe("installed");
  page.setDefaultTimeout(20_000);
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = `pkg-${Date.now().toString(36)}`;
  await addMachine(page, MACHINE!, name);
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  try {
    const nodes = (await call(owner, "GET", `/nodes?q=${name}`)) as { items: { id: string; name: string }[] };
    const id = nodes.items.find((n) => n.name === name)!.id;
    const online = async () =>
      ((await call(owner, "GET", `/nodes/${id}`)) as { node: { connection: { state: string } } }).node.connection.state;
    await expect.poll(online, { timeout: 60_000 }).toBe("online");
    const run = async (action: string, title: string) => {
      await page.goto(`/nodes/${id}/system/packages?q=hello`);
      await page.getByRole("button", { name: "hello 的更多操作", exact: true }).click({ timeout: 60_000 });
      await page.getByRole("menuitem", { name: action }).click();
      const dialog = page.getByRole("dialog", { name: title });
      await expect(dialog.getByText("會改什麼")).toBeVisible({ timeout: 60_000 });
      await dialog.getByRole("button", { name: action }).click();
      const link = page.getByRole("dialog", { name: "已送出" }).getByRole("link", { name: "查看這個工作" });
      const jobId = decodeURIComponent((await link.getAttribute("href"))!.split("job=").pop()!);
      await expect
        .poll(async () => ((await call(owner, "GET", `/jobs/${jobId}`)) as { job: { state: string } }).job.state, {
          timeout: 180_000,
        })
        .toBe("succeeded");
      await link.click();
    };
    await run("安裝", "安裝 hello？");
    expect(status()).toBe("installed");
    // apt's own words, in the job panel.
    await page.locator("details.hx-job-output > summary").click();
    await expect(page.getByText(/Unpacking hello/).first()).toBeVisible();
    await run("移除", "移除 hello？");
    expect(status()).not.toBe("installed");
    await page.locator("details.hx-job-output > summary").click();
    await expect(page.getByText(/Removing hello/).first()).toBeVisible();
    // The page that puts every host together reads this one too.
    await page.goto("/updates");
    await expect(page.getByRole("button", { name: "重新檢查" })).toBeEnabled({ timeout: 60_000 });
  } finally {
    await owner.dispose();
  }
});
