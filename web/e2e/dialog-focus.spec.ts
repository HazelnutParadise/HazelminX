import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { seedPrefs } from "./scan";

/**
 * Ticket 133: what is typed into a dialog stays in it. The dialog library moves the focus one animation
 * frame late; on a busy machine that took the focus out of the field in the middle of typing, and Enter
 * then pressed the close button. The frames are slowed down here so that the late move would always show.
 */
for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`keys pressed right after a dialog opens go into it (motion: ${reducedMotion})`, async ({
    page,
    browserName,
  }) => {
    const tab = browserName === "webkit" ? "Alt+Tab" : "Tab";
    await page.emulateMedia({ reducedMotion });
    await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
    await page.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) =>
        document.querySelector(".hx-dialog") ? raf(() => raf(() => raf(() => raf(() => raf(cb))))) : raf(cb);
    });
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
