import { expect, test, type Page } from "@playwright/test";
import { scanIssues } from "./scan";

/**
 * The degradation bar (ticket 017.5, ROB-004). The platform's state is answered here in Core's format: making
 * the real Core's database read-only would break every other test that shares it. That Core really refuses
 * writes in this state is covered by core/internal/api (TestDatabaseReadOnlyRefusesAccountAndHostWrites).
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

test("the real Core reports a healthy platform: no bar", async ({ page }) => {
  await page.goto("/projects");
  await expect(page.locator("main h1").first()).toHaveText("專案");
  const res = await page.request.get("/management/v1/platform-state");
  expect(await res.json()).toEqual({ degraded: false, mode: "", writable: true, allowedJobKinds: [] });
  await expect(page.locator(".hx-degraded")).toHaveCount(0);
});

test("read-only: the bar is on every page, write buttons are locked with the reason, and it leaves on recovery", async ({
  page,
}) => {
  let degraded = true;
  await page.route("**/management/v1/platform-state", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        degraded
          ? { degraded: true, mode: "database-read-only", writable: false, allowedJobKinds: [] }
          : { degraded: false, mode: "", writable: true, allowedJobKinds: [] },
      ),
    }),
  );
  await page.goto("/projects");
  const bar = page.locator(".hx-degraded");
  await expect(bar).toContainText("平台目前只能讀取");
  await expect(bar).toContainText("所有變更暫時停用");
  // The page head has one, and an empty list offers another: every one of them is locked.
  const adds = page.getByRole("button", { name: /新增專案/ });
  for (const add of await adds.all()) {
    await expect(add).toBeDisabled();
    await expect(add).toContainText("平台目前只能讀取，資料庫恢復前不能變更");
  }
  expect(await adds.count()).toBeGreaterThan(0);
  await scanAt(page, "projects while read-only");
  await shot(page, "degraded-projects");
  await shot(page, "degraded-projects", 360);

  // Another page: the same bar, and the hosts page's own write control is locked too.
  await page.goto("/nodes");
  await expect(bar).toContainText("平台目前只能讀取");
  await expect(page.getByRole("button", { name: /新增主機/ }).first()).toBeDisabled();
  await page.goto("/settings/members");
  await expect(bar).toContainText("平台目前只能讀取");
  await scanAt(page, "members while read-only");

  // Recovery: the state is read again within ten seconds and the bar leaves by itself.
  degraded = false;
  await expect(bar).toHaveCount(0, { timeout: 20_000 });
});
