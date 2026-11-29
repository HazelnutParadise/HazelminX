import { expect, test, type Page } from "@playwright/test";
import { scanIssues, watchErrors } from "./scan";

/** 法律與授權 (ticket 095): reached from the account menu; the sources and package lists are readable. */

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

test("the account menu leads to the licence, the sources and the package lists", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await page.getByRole("heading", { level: 1 }).waitFor();
  // The account button is named after who is signed in ("owner · 擁有者").
  await page.locator("button.hx-user").click();
  await page.getByRole("menuitem", { name: "法律與授權" }).click();
  await expect(page).toHaveURL(/\/legal$/);
  await expect(page.locator("main h1").first()).toHaveText("法律與授權");
  await expect(page.getByText("HazelminX 以 GNU General Public License, version 3 授權。")).toBeVisible();
  await expect(page.getByText(/目前還沒有決定/)).toBeVisible();
  const sources = page.getByRole("region", { name: "HazelminX 取材的專案" });
  await expect(sources.getByText("1Panel", { exact: true })).toBeVisible();
  await expect(sources.getByText("Komodo Periphery", { exact: true })).toBeVisible();
  await scanAt(page, "legal page");
  // A list opens and shows packages with their licences.
  await page.getByText(/^Go 模組（HazelminX 伺服器）· \d+ 個$/).click();
  await expect(page.getByRole("cell", { name: "github.com/gin-gonic/gin" })).toBeVisible();
  await scanAt(page, "legal page with a list open");
  if (process.env.HAZELMINX_E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/legal-1440.png`, fullPage: false });
    await page.setViewportSize({ width: 360, height: 900 });
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/legal-360.png`, fullPage: false });
  }
  expect(errors).toEqual([]);
});
