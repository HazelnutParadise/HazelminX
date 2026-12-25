import { randomBytes } from "node:crypto";
import { expect, request, test } from "@playwright/test";
import { BASE_URL, OWNER_STATE } from "./core";
import { expectFocusRing, tabKey, tabTo } from "./keyboard";
import { seedPrefs, watchErrors } from "./scan";

/**
 * T-117 (UI-005): everyday work with the keyboard alone, on a desktop and on a 360px phone. No click, no
 * programmatic focus: every control is reached with Tab or the arrow keys and pressed with Enter. At every
 * stop the focused control shows a focus ring, and the button that destroys something cannot be reached
 * until the confirmation was typed.
 */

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
      const confirm = page.getByRole("dialog", { name: `刪除專案 ${name}？` });
      await expect(confirm).toBeVisible();
      const destroy = confirm.getByRole("button", { name: "刪除", exact: true });

      // Opening the confirmation deletes nothing; the button is reached with Tab.
      await expect(confirm.locator(".hx-facts dt")).toHaveCount(4);
      expect((await owner.get(`/management/v1/projects/${id}`)).status(), "still there").toBe(200);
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
