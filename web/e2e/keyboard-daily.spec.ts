import { randomBytes } from "node:crypto";
import { expect, request, test, type Locator, type Page } from "@playwright/test";
import { BASE_URL, OWNER_STATE } from "./core";
import { seedPrefs, watchErrors } from "./scan";

/**
 * T-117 (UI-005): everyday work with the keyboard alone, on a desktop and on a 360px phone. No click, no
 * programmatic focus: every control is reached with Tab or the arrow keys and pressed with Enter. At every
 * stop the focused control shows a focus ring, and the button that destroys something cannot be reached
 * until the confirmation was typed.
 */

// Safari stops at links only with Option+Tab (unless the person changed a system setting).
const tabKey = (browserName: string) => (browserName === "webkit" ? "Alt+Tab" : "Tab");

/**
 * The focused element draws a ring: the app's outline, or a shadow where a component draws its own.
 * A dialog passes the focus from its edge back to its first control, and for a moment nothing has it; that
 * moment is waited out. Focus that stays nowhere, or a control without a ring, fails.
 */
async function expectFocusRing(page: Page, where: string) {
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
async function tabTo(page: Page, target: Locator, browserName: string, where: string) {
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) break;
    await page.keyboard.press(tabKey(browserName));
    await expectFocusRing(page, `${where}, stop ${i + 1}`);
  }
  await expect(target, where).toBeFocused();
}

for (const width of [1440, 360] as const) {
  test(`keyboard only @${width}: create a project, then delete it after typing its name`, async ({
    page,
    browserName,
  }) => {
    const errors = watchErrors(page);
    await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
    await page.setViewportSize({ width, height: 900 });
    const name = `kbd-${width}-${randomBytes(3).toString("hex")}`;
    const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
    try {
      await page.goto("/projects");
      await page.getByRole("heading", { level: 1 }).waitFor();

      // The first Tab is the skip link; Enter puts the focus on the page's content.
      await page.keyboard.press(tabKey(browserName));
      await expect(page.getByRole("link", { name: "跳到主要內容" })).toBeFocused();
      await expectFocusRing(page, "skip link");
      await page.keyboard.press("Enter");
      await expect(page.locator("main#main")).toBeFocused();

      // Create.
      await tabTo(page, page.getByRole("button", { name: "新增專案" }).first(), browserName, "to 新增專案");
      await page.keyboard.press("Enter");
      const create = page.getByRole("dialog", { name: "新增專案" });
      await expect(create).toBeVisible();
      // The dialog takes the focus; typing goes into its first field without another key.
      await expect(create.getByLabel("專案名稱")).toBeFocused();
      await page.keyboard.type(name);
      await tabTo(page, create.getByRole("button", { name: "建立專案" }), browserName, "to 建立專案");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      const made = (await (await owner.get(`/management/v1/projects?limit=200`)).json()) as {
        items: { id: string; name: string }[];
      };
      const id = made.items.find((p) => p.name === name)?.id;
      expect(id, "the project exists on Core").toBeTruthy();

      // Delete: the menu opens with Enter, its items are walked with the arrow keys.
      await tabTo(page, page.getByRole("button", { name: `${name} 的更多操作` }), browserName, "to the project's menu");
      await page.keyboard.press("Enter");
      const del = page.getByRole("menuitem", { name: "刪除專案" });
      for (let i = 0; i < 12 && !(await del.evaluate((el) => el === document.activeElement)); i++)
        await page.keyboard.press("ArrowDown");
      await expect(del).toBeFocused();
      await page.keyboard.press("Enter");
      const confirm = page.getByRole("dialog", { name: `刪除專案 ${name}` });
      await expect(confirm).toBeVisible();
      const destroy = confirm.getByRole("button", { name: "刪除", exact: true });

      // Before the name is typed the destructive button is off, and Enter in the field deletes nothing.
      await expect(destroy).toBeDisabled();
      const field = confirm.getByLabel(`輸入 ${name} 確認`);
      await tabTo(page, field, browserName, "to the confirmation field");
      await page.keyboard.type("not-the-name");
      await page.keyboard.press("Enter");
      await expect(destroy).toBeDisabled();
      expect((await owner.get(`/management/v1/projects/${id}`)).status(), "still there").toBe(200);

      // With the name typed, the button can be reached and pressed.
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(name);
      await expect(destroy).toBeEnabled();
      await tabTo(page, destroy, browserName, "to 刪除");
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/projects$/);
      expect((await owner.get(`/management/v1/projects/${id}`)).status(), "deleted").toBe(404);
      expect(errors, "page and console errors").toEqual([]);
    } finally {
      await owner.dispose();
    }
  });
}
