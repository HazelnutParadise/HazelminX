import { expect, type Locator, type Page } from "@playwright/test";

// Safari stops at links only with Option+Tab (unless the person changed a system setting).
export const tabKey = (browserName: string) => (browserName === "webkit" ? "Alt+Tab" : "Tab");

/**
 * The focused element draws a ring: the app's outline, or a shadow where a component draws its own.
 * A dialog passes the focus from its edge back to its first control, and for a moment nothing has it; that
 * moment is waited out. Focus that stays nowhere, or a control without a ring, fails.
 */
export async function expectFocusRing(page: Page, where: string) {
  const look = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return "nothing has the focus";
      const cs = getComputedStyle(el);
      const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
      const shadow = cs.boxShadow !== "none";
      return outline || shadow
        ? ""
        : `no ring on <${el.tagName.toLowerCase()}> "${(el.innerText || el.getAttribute("aria-label") || "").slice(0, 40)}"`;
    });
  await expect.poll(look, { message: where, timeout: 1_000, intervals: [20, 50, 100] }).toBe("");
}

/** Presses Tab until `target` has the focus, checking the ring at every stop on the way. */
export async function tabTo(page: Page, target: Locator, browserName: string, where: string) {
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) break;
    await page.keyboard.press(tabKey(browserName));
    await expectFocusRing(page, `${where}, stop ${i + 1}`);
  }
  await expect(target, where).toBeFocused();
}
