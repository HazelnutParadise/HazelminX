import { expect, test, type Page } from "@playwright/test";
import { createUser, signedInContext } from "./core";
import { scanIssues } from "./scan";

/**
 * List bounds (ticket 017.4, ROB-008) against the real Core. A list over its cap needs more than 10,000 rows,
 * so the job list's first answer is given here with Core's own metadata for that case; the background query
 * it offers is then sent to the real Core, runs as a real job, and its stored rows are read back.
 */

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

async function shot(page: Page, name: string, width = 1440) {
  if (!process.env.HAZELMINX_E2E_SHOTS) return;
  await page.setViewportSize({ width, height: 900 });
  await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/${name}-${width}.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
}

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

const oneJob = {
  id: "job_capped_row",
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
};

test("every list states its bounds at the bottom", async ({ page }) => {
  await page.goto("/settings/members");
  const foot = page.locator(".hx-list-foot").first();
  await expect(foot).toContainText(/已顯示 \d+ 筆，共 \d+ 筆/);
  await expect(foot).toContainText(/每頁 200 筆 · 最多瀏覽 [\d,]+ 筆 · 查詢 \d+ 秒逾時/);
  await scanAt(page, "members list foot");
});

test("a list over its cap says so, runs as a job on the real Core, and the job shows the rows (T-164, T-182)", async ({
  page,
  browser,
}) => {
  // Only the list read (limit=50) is answered here; the counts and the job itself go to Core.
  await page.route(/\/management\/v1\/jobs\?[^#]*limit=50/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [oneJob],
        page: {
          limit: 50,
          queryCap: 10000,
          timeoutSeconds: 10,
          total: 25000,
          capped: true,
          timedOut: false,
          sort: "-createdAt",
          backgroundQuery: { list: "jobs", sort: "-createdAt" },
        },
      }),
    }),
  );
  await page.goto("/activity");
  const foot = page.locator(".hx-list-foot");
  await expect(foot).toContainText("已顯示 1 筆 · 可瀏覽前 10,000 筆／總數 25,000");
  await expect(foot).toContainText("每頁 50 筆 · 最多瀏覽 10,000 筆 · 查詢 10 秒逾時");
  await scanAt(page, "activity list over its cap");
  await shot(page, "list-capped");
  await shot(page, "list-capped", 360);

  await foot.getByRole("button", { name: "改成背景工作" }).click();
  await expect(page).toHaveURL(/\/activity\?job=job_/);
  const panel = page.getByRole("dialog");
  // The real job finishes, and its stored rows are the real job list (at least this query's own job).
  const result = panel.getByRole("region", { name: "查詢結果" });
  await expect(result).toContainText(/存了 [\d,]+ 筆，符合的共 [\d,]+ 筆 · 保留到 /, { timeout: 30_000 });
  await expect(result.getByRole("columnheader")).toHaveText(["kind", "state", "createdAt", "id"]);
  // The time is shown in the account's zone, not as the raw timestamp.
  await expect(result.getByRole("row").nth(1)).toContainText(/\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d/);
  await expect(result.getByRole("row").nth(1)).toBeVisible();
  await expect(result.locator(".hx-list-foot")).toContainText(/每頁 100 筆/);
  await scanAt(page, "background query result");
  await shot(page, "list-query-result");
  await shot(page, "list-query-result", 360);

  // Another account that may read jobs sees the job, but not the rows: Core answers "not found" for the
  // result, and the panel says who can see it instead of looking broken.
  const jobId = new URL(page.url()).searchParams.get("job")!;
  const other = await signedInContext(browser, await createUser("auditor", "lq"));
  try {
    for (const path of [`/list-queries/${jobId}`, `/list-queries/${jobId}/items`]) {
      const res = await other.request.get(`/management/v1${path}`);
      expect(res.status(), path).toBe(404);
      expect(await res.text(), path).not.toContain("job_");
    }
    const theirs = await other.newPage();
    await theirs.goto(`/activity?job=${jobId}`);
    const theirPanel = theirs.getByRole("dialog");
    await expect(theirPanel.getByText("結果只有送出這個查詢的帳號看得到。")).toBeVisible();
    await expect(theirPanel.getByRole("columnheader")).toHaveCount(0);
  } finally {
    await other.close();
  }
});
