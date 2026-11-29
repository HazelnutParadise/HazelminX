import { expect, test, type Page, type Route } from "@playwright/test";
import { scanIssues, watchErrors } from "./scan";

/**
 * 活動 › 工作 and the job panel (ticket 017.1). The first test reads the real Core's jobs. The others answer
 * /management/v1/jobs* with bodies in Core's format so every state can be shown and scanned; sign-in and all
 * other calls still go to the real Core.
 */

const h1 = (page: Page) => page.locator("main h1").first();
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

function job(over: Record<string, unknown>) {
  return {
    id: "job_x",
    requestId: "r",
    requestHash: "h",
    kind: "compose.deploy",
    state: "succeeded",
    progress: 100,
    currentStep: 0,
    steps: [],
    cancellable: false,
    cancelRequested: false,
    reversible: true,
    retryCount: 0,
    planVersion: 1,
    controlGeneration: 0,
    lastEventSeq: 0,
    budget: { maxConcurrent: 1, reserveBytes: 0 },
    createdAt: ago(3600),
    updatedAt: ago(3600),
    ...over,
  };
}

const running = job({
  id: "job_run",
  state: "running",
  requester: "someone-else",
  resources: [{ kind: "compose-project", id: "report" }],
  createdAt: ago(84),
  startedAt: ago(84),
  currentStep: 2,
  cancellable: true,
  steps: [
    {
      index: 0,
      name: "fetch source",
      status: "done",
      startedAt: ago(84),
      finishedAt: ago(76),
      cancellable: true,
      irreversible: false,
      retryable: true,
    },
    {
      index: 1,
      name: "build image",
      status: "done",
      startedAt: ago(76),
      finishedAt: ago(14),
      cancellable: true,
      irreversible: false,
      retryable: true,
    },
    {
      index: 2,
      name: "start the new version and check it",
      status: "running",
      startedAt: ago(14),
      logTail: ["starting web (new version)…", "waiting for health check 2 / 3"],
      cancellable: true,
      irreversible: false,
      retryable: false,
    },
    { index: 3, name: "switch traffic", status: "pending", cancellable: false, irreversible: false, retryable: false },
    {
      index: 4,
      name: "stop the old version",
      status: "pending",
      cancellable: false,
      irreversible: false,
      retryable: false,
    },
  ],
});
const failed = job({
  id: "job_fail",
  state: "failed",
  requester: "system:nodes",
  resources: [
    { kind: "compose-project", id: "shop-with-a-rather-long-project-name-that-has-to-wrap-instead-of-being-cut" },
  ],
  createdAt: ago(38 * 60),
  errorCode: "PRECHECK_FAILED",
  stateReason:
    "the file system at /data on this host has no free inodes: it may still have space, but no new file can be created under /data/app",
  diagnostics: {
    errorSummary:
      "the file system at /data on this host has no free inodes: it may still have space, but no new file can be created under /data/app",
    suggestedActions: ["free-space", "choose-another-destination"],
  },
});
// T-175: a name with a direction override, a value with a line break and a control character, and a legal
// name of more than 100 characters; plus terminal output with colours and a screen-clearing sequence.
const weird = job({
  id: "job_weird",
  state: "running",
  kind: "node.inspect",
  requester: "system:nodes",
  resources: [
    { kind: "container", id: "invoice\u202Efdp.exe" },
    { kind: "label", id: "line1\nline2\u0007" },
    { kind: "container", id: "c".repeat(120) },
  ],
  createdAt: ago(30),
  startedAt: ago(30),
  currentStep: 0,
  steps: [
    {
      index: 0,
      name: "read\u200b container",
      status: "running",
      startedAt: ago(30),
      logTail: [
        "\u001b[32mok\u001b[0m 12 containers",
        "\u001b[2J\u001b[31mERROR\u001b[0m one failed\u0008",
        "\u001b[1;33mwarning\u001b[0m slow disk",
      ],
      cancellable: false,
      irreversible: false,
      retryable: true,
    },
  ],
});
const rows = [
  running,
  failed,
  weird,
  job({ id: "job_ok", kind: "node.recheck", requester: "system:nodes", createdAt: ago(5 * 3600) }),
  job({ id: "job_cancelled", state: "cancelled", requester: "schedule:nightly", createdAt: ago(26 * 3600) }),
  job({ id: "job_attention", state: "needs_attention", kind: "an.unnamed.kind", createdAt: ago(50 * 3600) }),
];

async function mockJobs(page: Page) {
  await page.route("**/management/v1/jobs**", async (route: Route) => {
    const url = new URL(route.request().url());
    const one = url.pathname.match(/\/jobs\/([^/]+)$/);
    if (one) {
      const hit = rows.find((j) => j.id === one[1]);
      return hit
        ? route.fulfill({ status: 200, json: { job: hit } })
        : route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "not found", retryable: false } });
    }
    const states = url.searchParams.getAll("state");
    const items = rows.filter((j) => states.length === 0 || states.includes(j.state as string));
    const limit = Number(url.searchParams.get("limit") ?? 50);
    return route.fulfill({
      status: 200,
      json: {
        items: items.slice(0, limit),
        page: {
          limit,
          queryCap: 10000,
          timeoutSeconds: 10,
          total: items.length,
          capped: false,
          timedOut: false,
          sort: "-createdAt",
        },
      },
    });
  });
}

async function scanAt(page: Page, label: string) {
  for (const [width, mode] of [
    [1440, "dark"],
    [360, "dark"],
    [1440, "light"],
    [360, "light"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((m) => document.documentElement.setAttribute("data-mode", m), mode);
    expect(await scanIssues(page), `${label} @${width} ${mode}`).toEqual([]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-mode", "dark"));
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("the real Core's jobs: the page opens and says what it has", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/activity");
  await expect(h1(page)).toHaveText("活動");
  // Whatever other tests have submitted so far: an empty platform or a table, never a blank page.
  await expect(page.getByText("還沒有任何工作").or(page.getByRole("table"))).toBeVisible();
  await scanAt(page, "activity (real Core)");
  expect(errors).toEqual([]);
});

test("the list shows every state, filters by result, and the top bar counts jobs under way", async ({ page }) => {
  const errors = watchErrors(page);
  await mockJobs(page);
  await page.goto("/activity");
  const table = page.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(rows.length + 1);
  await expect(page.getByText("2 件工作正在做，2 件沒有完成。")).toBeVisible();
  await expect(page.getByRole("link", { name: "進行中的工作 · 2 個工作進行中" })).toBeVisible();
  await expect(table.getByText("第 3 步，共 5 步")).toBeVisible();
  // A kind with no name yet is shown as it is, not hidden.
  await expect(table.getByText("an.unnamed.kind")).toBeVisible();
  await scanAt(page, "activity list");
  if (process.env.HAZELMINX_E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/activity-1440-dark.png`, fullPage: true });
    await page.setViewportSize({ width: 360, height: 900 });
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/activity-360-dark.png`, fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  await page.getByRole("button", { name: "沒完成 2" }).click();
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(page).toHaveURL(/\?result=failed$/);
  await page.reload();
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "沒完成 2" })).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
});

test("the job panel shows the steps, survives a reload, and explains a job that did not finish", async ({ page }) => {
  const errors = watchErrors(page);
  await mockJobs(page);
  await page.goto("/activity");
  await page.getByRole("button", { name: "查看：部署 report" }).click();
  const panel = page.getByRole("dialog", { name: "部署 report" });
  await expect(panel.getByRole("list", { name: "步驟" }).getByRole("listitem")).toHaveCount(5);
  await expect(panel.getByLabel("這一步最新的輸出")).toContainText("waiting for health check 2 / 3");
  await expect(panel.getByText("可以關掉這個面板，工作不會中斷。")).toBeVisible();
  await expect(panel.getByRole("button", { name: "取消部署" })).toBeEnabled();
  await scanAt(page, "job panel (under way)");
  if (process.env.HAZELMINX_E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/job-run-1440-dark.png` });
    await page.setViewportSize({ width: 360, height: 900 });
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/job-run-360-dark.png` });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  // The address alone brings the panel back.
  await expect(page).toHaveURL(/\?job=job_run$/);
  await page.reload();
  await expect(page.getByRole("dialog", { name: "部署 report" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "關閉" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: /^看原因：部署 shop-with/ }).click();
  const why = page.getByRole("dialog");
  await expect(why.getByText("工作失敗，沒有完成")).toBeVisible();
  await expect(why.getByText(/no free inodes/)).toBeVisible();
  await expect(why.getByText("清出磁碟空間後再試")).toBeVisible();
  await scanAt(page, "job panel (failed)");
  if (process.env.HAZELMINX_E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/job-fail-1440-light.png` });
  }
  expect(errors).toEqual([]);
});

test("hidden characters are drawn as marks, long names wrap whole, and terminal colours are kept (T-175)", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await mockJobs(page);
  await page.goto("/activity?job=job_weird");
  const panel = page.getByRole("dialog");
  // The direction override is a visible mark, so the name reads in the order it was written.
  await expect(panel.getByRole("heading").first()).toContainText("invoice⟨U+202E⟩fdp.exe");
  await expect(panel.getByRole("heading").first()).toContainText("line1⟨U+000A⟩line2⟨U+0007⟩");
  await expect(panel.getByRole("heading").first()).toContainText("c".repeat(120));
  await expect(panel.getByRole("list", { name: "步驟" }).getByText("read⟨U+200B⟩ container")).toBeVisible();
  // Colours survive; the screen-clearing sequence is removed and counted; the backspace is marked.
  const log = panel.getByLabel("這一步最新的輸出");
  await expect(log.locator(".hx-ansi-green")).toHaveText("ok");
  await expect(log.locator(".hx-ansi-red")).toHaveText("ERROR");
  await expect(log.locator(".hx-ansi-yellow.hx-ansi-bold")).toHaveText("warning");
  await expect(log).toContainText("one failed⟨U+0008⟩");
  await expect(panel.getByText("已移除 1 個終端機控制序列").first()).toBeVisible();
  // The list row is safe too, at phone width where the target moves under the job's name.
  await page.setViewportSize({ width: 360, height: 900 });
  await expect(page.locator(".hx-jobs .hx-job-on").filter({ hasText: "invoice" })).toContainText(
    "invoice⟨U+202E⟩fdp.exe",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(
    await page.evaluate(() => document.body.innerText.includes("\u001b") || document.body.innerText.includes("\u202e")),
  ).toBe(false);
  await scanAt(page, "job panel (hidden characters and colours)");
  if (process.env.HAZELMINX_E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/job-weird-1440-dark.png` });
    await page.setViewportSize({ width: 360, height: 900 });
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/job-weird-360-dark.png`, fullPage: true });
    await page.evaluate(() => document.documentElement.setAttribute("data-mode", "light"));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/job-weird-1440-light.png` });
  }
  expect(errors).toEqual([]);
});

test("project and commit-or-branch filters go to the real Core and stay in the address (ticket 017.1)", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const answers: number[] = [];
  page.on("response", (r) => {
    if (r.url().includes("/management/v1/jobs?") && r.url().includes("limit=50")) answers.push(r.status());
  });
  await page.goto("/activity");
  await expect(h1(page)).toHaveText("活動");
  const search = page.getByLabel("commit 或分支");
  await search.fill("3f9a2c1");
  await expect(page).toHaveURL(/[?&]q=3f9a2c1/);
  // Core takes the filter (a refusal would be 400) and nothing on this fresh platform matches it.
  await expect(page.getByText("沒有符合的工作")).toBeVisible();
  await expect(page.getByText("還沒有任何工作")).toHaveCount(0);
  expect(answers.length).toBeGreaterThan(0);
  expect(answers.every((s) => s === 200)).toBe(true);
  // Wildcards are text to Core, not patterns.
  await search.fill("%");
  await expect(page).toHaveURL(/[?&]q=%25/);
  await expect(page.getByText("沒有符合的工作")).toBeVisible();
  await expect(page.getByText("還沒有任何工作")).toHaveCount(0);
  await scanAt(page, "activity with the search filled");
  // A reload keeps what was searched.
  await page.reload();
  await expect(page.getByLabel("commit 或分支")).toHaveValue("%");
  expect(errors).toEqual([]);
});
