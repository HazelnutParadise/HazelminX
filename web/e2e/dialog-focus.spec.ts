import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { seedPrefs } from "./scan";

/**
 * Ticket 133: what is typed into a dialog stays in it. The dialog library moves the focus one animation
 * frame late; on a busy machine that took the focus out of the field in the middle of typing, and Enter
 * then pressed the close button. The frames are slowed down here so that the late move would always show.
 */
const slowFrames = (page: Page) =>
  page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      document.querySelector(".hx-dialog") ? raf(() => raf(() => raf(() => raf(() => raf(cb))))) : raf(cb);
  });

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`keys pressed right after a dialog opens go into it (motion: ${reducedMotion})`, async ({
    page,
    browserName,
  }) => {
    const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
    await page.emulateMedia({ reducedMotion });
    await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
    await slowFrames(page);
    const name = `focus-${randomBytes(3).toString("hex")}`;
    await page.goto("/projects");
    await page.getByRole("button", { name: "新增專案" }).first().click();
    await page.getByLabel("專案名稱").fill(name);
    await page.getByRole("button", { name: "建立專案" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

    const menu = page.getByRole("button", { name: `${name} 的更多操作` });
    const rename = page.getByRole("menuitem", { name: "改名與說明" });
    const dialog = page.getByRole("dialog");
    for (let round = 0; round < 6; round++) {
      await menu.focus();
      await page.keyboard.press("Enter");
      await rename.waitFor();
      await expect(rename).toBeFocused();
      await page.keyboard.press("Enter");
      await dialog.waitFor();
      const first = dialog.getByRole("textbox").first();
      // No key is needed to get into the dialog, and going round it backwards and forwards stays inside.
      expect(await first.evaluate((el) => el === document.activeElement), `round ${round}: first field`).toBe(true);
      const back = tab.replace("Tab", "Shift+Tab");
      await page.keyboard.press(back);
      await page.keyboard.press(tab);
      await page.keyboard.press("End");
      await page.keyboard.type("-typed-at-once");
      await page.waitForTimeout(250);
      await expect(first, `round ${round}`).toHaveValue(`${name}-typed-at-once`);
      await expect(first).toBeFocused();
      // Esc asks, because something was typed; closing puts the focus back on the menu's button.
      await page.keyboard.press("Escape");
      await dialog.getByRole("button", { name: "不儲存，關閉" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(menu).toBeFocused();
    }
  });
}

test("a password typed right after going round the reauthentication dialog stays in its field", async ({
  page,
  browserName,
}) => {
  const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await slowFrames(page);
  // The owner signed in a moment ago, so Core would not ask; everything else on the page is real.
  await page.route("**/management/v1/tokens", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 403,
          json: { code: "REAUTHENTICATION_REQUIRED", message: "Sign in again.", retryable: false },
        })
      : route.fallback(),
  );
  await page.goto("/settings/developer");
  await page.getByRole("button", { name: "新增", exact: true }).click();
  const form = page.getByRole("dialog", { name: "新增 API Token" });
  await form.getByRole("checkbox", { name: "擁有者 · 全部" }).check();
  await form.getByLabel("用途").fill("focus");
  await page.keyboard.press("Enter");
  const password = page.locator('input[type="password"]');
  await password.waitFor();
  // The field has autoFocus, so opening is safe by itself; the late jump comes from passing the dialog's edge.
  await page.keyboard.press(tab.replace("Tab", "Shift+Tab"));
  await page.keyboard.press(tab);
  await page.keyboard.type("typed-at-once");
  await page.waitForTimeout(250);
  await expect(password).toHaveValue("typed-at-once");
  await expect(password).toBeFocused();
  await expect(page.getByLabel("用途", { exact: true })).toHaveValue("focus");
});
