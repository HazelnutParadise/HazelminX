import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { scanIssues, seedPrefs } from "./scan";

/**
 * A popup is put on the page see-through and starts to fade in one frame later. A scan that looked for
 * running animations before that frame found none, and then measured half-faded text (CI, WebKit: 1.38 for
 * the members' row menu). The fade is made slower here and its start later, so that this always shows.
 */
test("a scan right after a menu opens measures it once it is fully drawn", async ({ page }) => {
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    const after = (frames: number, cb: FrameRequestCallback): number =>
      raf((t) => (frames > 0 ? after(frames - 1, cb) : cb(t)));
    window.requestAnimationFrame = (cb) => after("slow" in document.documentElement.dataset ? 10 : 0, cb);
  });
  const name = `scan-${randomBytes(3).toString("hex")}`;
  await page.goto("/projects");
  await page.getByRole("button", { name: "新增專案" }).first().click();
  await page.getByLabel("專案名稱").fill(name);
  await page.getByRole("button", { name: "建立專案" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await page.addStyleTag({ content: "[role=menu] { transition: opacity 900ms linear !important; }" });

  await page.evaluate(() => (document.documentElement.dataset.slow = ""));
  await page.getByRole("button", { name: `${name} 的更多操作` }).click();
  await page.getByRole("menu").waitFor();
  expect(await scanIssues(page)).toEqual([]);
  expect(await page.getByRole("menu").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
});
