import { expect, test, type Page } from "@playwright/test";
import { scanIssues } from "./scan";

/**
 * Page states (ticket 017.3, UI-007 and UI-011) against the real Core. A read is made to fail by aborting
 * the request or answering it with an error body in Core's format; everything else goes to Core.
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

const PROJECTS = /\/management\/v1\/projects(\?.*)?$/;

test("a list that cannot be read is a failure in four parts with a retry, not an empty list", async ({ page }) => {
  let fail = true;
  await page.route(PROJECTS, (route) =>
    fail
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          headers: { "X-Trace-ID": "trace-e2e-1" },
          body: JSON.stringify({ code: "INTERNAL", message: "database is locked", traceId: "trace-e2e-1" }),
        })
      : route.continue(),
  );
  await page.goto("/projects");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("讀不到專案清單");
  await expect(alert.locator("dt")).toHaveText(["發生什麼事", "影響", "接下來"]);
  await expect(alert).toContainText("專案本身不受影響，還在主機上運作。");
  await expect(page.getByText("還沒有專案")).toHaveCount(0);
  // The evidence is folded and complete.
  await alert.getByText("原始錯誤訊息").click();
  await expect(alert).toContainText("代碼 INTERNAL · HTTP 500 · 追蹤碼 trace-e2e-1");
  await expect(alert.locator("pre")).toContainText("database is locked");
  await scanAt(page, "projects list failed");
  await shot(page, "state-load-failed");
  await shot(page, "state-load-failed", 360);

  fail = false;
  await alert.getByRole("button", { name: "再試一次" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator("main h1").first()).toHaveText("專案");
});

test("a request that never gets an answer says the server cannot be reached", async ({ page }) => {
  await page.route(PROJECTS, (route) => route.abort("connectionrefused"));
  await page.goto("/projects");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("連不上 HazelminX 伺服器。", { timeout: 20_000 });
  await expect(alert).toContainText("確認這台電腦連得到 HazelminX 伺服器");
});

test("when a refresh fails the rows stay and the note says when they were read", async ({ page }) => {
  await page.goto("/nodes");
  await expect(page.locator("main h1").first()).toHaveText("主機");
  await page.waitForLoadState("networkidle");
  await page.route("**/management/v1/nodes*", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ code: "PLATFORM_DEGRADED", message: "read-only", retryable: true }),
    }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  // The event re-reads the list unless the 10-second refresh is already on its way; then the next refresh fails.
  await expect(page.getByText(/更新失敗 · 畫面上是 \d\d:\d\d:\d\d 讀到的資料/)).toBeVisible({ timeout: 20_000 });
  await scanAt(page, "hosts list stale");
  await shot(page, "state-stale");
  await shot(page, "state-stale", 360);
});

test("going offline shows whose connection is down, and the banner leaves when it is back", async ({
  page,
  context,
}) => {
  await page.goto("/projects");
  await expect(page.locator("main h1").first()).toHaveText("專案");
  await context.setOffline(true);
  const banner = page.locator(".hx-offline");
  await expect(banner).toContainText("這台電腦離線了");
  await expect(banner).toContainText("主機不受影響。");
  await scanAt(page, "offline banner");
  await shot(page, "state-offline");
  await shot(page, "state-offline", 360);
  await context.setOffline(false);
  await expect(banner).toHaveCount(0);
});
