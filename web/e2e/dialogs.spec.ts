import { expect, test, type Page } from "@playwright/test";
import { scanIssues, seedPrefs, watchErrors } from "./scan";

/**
 * The dialog closing rule (ticket 017.9, DESIGN.md 對話框關閉規則) on a real page: a dialog that holds typed
 * input does not close on the backdrop, and Esc asks before dropping it.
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
  await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/${name}-${width}.png` });
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.beforeEach(async ({ page }) => {
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("a dialog with typed input stays on a backdrop click and asks on Esc; an empty one just closes", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto("/projects");
  const open = page.getByRole("button", { name: "新增專案" }).first();
  const dialog = page.getByRole("dialog", { name: "新增專案" });

  // Nothing typed: the backdrop and Esc both mean cancel.
  await open.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(8, 400);
  await expect(dialog).toHaveCount(0);
  await open.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Something typed: the backdrop does nothing but flash the frame.
  await open.click();
  await dialog.getByLabel("專案名稱").fill("half-typed");
  await page.mouse.click(8, 400);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveClass(/hx-dialog--flash/);
  await expect(dialog.getByLabel("專案名稱")).toHaveValue("half-typed");

  // Esc asks; the dialog's own buttons give way to the question.
  await page.keyboard.press("Escape");
  const ask = dialog.getByRole("group", { name: "輸入的內容還沒儲存。" });
  await expect(ask).toBeVisible();
  await expect(dialog.getByRole("button", { name: "建立專案" })).toHaveCount(0);
  await scanAt(page, "dialog asking about unsaved input");
  await shot(page, "dialog-ask");
  await shot(page, "dialog-ask", 360);
  await ask.getByRole("button", { name: "繼續編輯" }).click();
  await expect(ask).toHaveCount(0);
  await expect(dialog.getByLabel("專案名稱")).toHaveValue("half-typed");
  await expect(dialog.getByRole("button", { name: "建立專案" })).toBeVisible();

  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "不儲存，關閉" }).click();
  await expect(dialog).toHaveCount(0);
  // Nothing was created.
  await expect(page.getByRole("link", { name: "half-typed", exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a dialog taller than the screen scrolls inside, and its buttons stay in reach", async ({ page }) => {
  await page.goto("/projects");
  await page.getByRole("button", { name: "新增專案" }).first().click();
  const dialog = page.getByRole("dialog", { name: "新增專案" });
  await expect(dialog).toBeVisible();
  // A phone held sideways, or with its keyboard open.
  await page.setViewportSize({ width: 640, height: 260 });
  await expect(dialog.getByRole("button", { name: "建立專案" })).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((el) => el.scrollHeight > el.clientHeight), "the content does not fit").toBe(true);
  const last = dialog.getByRole("textbox").last();
  await last.focus();
  await expect(last).toBeInViewport({ ratio: 1 });
  // In view is not enough: the row of buttons lies over the content that scrolls under it.
  const field = await last.boundingBox();
  const save = await dialog.getByRole("button", { name: "建立專案" }).boundingBox();
  expect(field!.y + field!.height).toBeLessThanOrEqual(save!.y);
});
