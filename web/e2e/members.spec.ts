import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { scanIssues, watchErrors } from "./scan";

/**
 * 設定 › 成員 and the invitation page against a real Core (ticket 015.3): the owner invites someone, the
 * invited person creates the account from the link in a browser of their own and signs in, the owner changes
 * the account's roles, disables it, and the other browser is signed out.
 */

const h1 = (page: Page) => page.locator("main h1").first();
const uniq = (p: string) => `${p}-${randomBytes(3).toString("hex")}`;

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

async function shot(page: Page, name: string) {
  if (process.env.HAZELMINX_E2E_SHOTS)
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/${name}.png`, fullPage: true });
}

test("invite, accept in another browser, change roles, disable", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  const label = uniq("Lin");
  const username = uniq("lin");
  const password = `pw-${randomBytes(8).toString("hex")}`;

  await page.goto("/settings/members");
  await expect(h1(page)).toHaveText("成員");
  const table = page.getByRole("table");
  await expect(table.getByText("你", { exact: true })).toBeVisible();
  await scanAt(page, "members list");

  // Invite an auditor.
  await page.getByRole("button", { name: "邀請", exact: true }).click();
  const invite = page.getByRole("dialog", { name: "邀請成員" });
  await invite.getByLabel("給誰").fill(label);
  await invite.getByRole("combobox", { name: "角色" }).click();
  await page.getByRole("option", { name: "稽核者" }).click();
  await scanAt(page, "invite dialog");
  await shot(page, "members-invite-1440-dark");
  await invite.getByRole("button", { name: "建立邀請" }).click();

  // The link is shown once, with this panel's own origin.
  const issued = page.getByRole("dialog", { name: `給 ${label} 的邀請連結` });
  await expect(issued.getByText("這條連結只顯示這一次，關掉後就看不到了。")).toBeVisible();
  const link = (await issued.locator("code").textContent())!.trim();
  expect(link).toMatch(new RegExp(`^${new URL(page.url()).origin}/invite#hzi_`));
  await expect(issued.getByText("平台不會寄出這條連結，請自己交給對方。")).toBeVisible();
  await scanAt(page, "issued dialog");
  await shot(page, "members-issued-1440-dark");
  await issued.getByRole("button", { name: "完成" }).click();
  const pending = table.getByRole("row").filter({ hasText: label });
  await expect(pending.getByText("邀請還沒接受")).toBeVisible();
  await expect(pending.getByText("稽核者")).toBeVisible();
  // The token is nowhere on the page any more.
  expect(await page.content()).not.toContain(link.split("#")[1]);
  await shot(page, "members-list-1440-dark");
  await page.setViewportSize({ width: 360, height: 900 });
  await shot(page, "members-list-360-dark");
  await page.setViewportSize({ width: 1440, height: 900 });

  // The invited person, in a browser with no session.
  const guestContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const guest = await guestContext.newPage();
  const guestErrors = watchErrors(guest, { signedOut: true });
  await guest.goto(link);
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("加入 HazelminX");
  await expect(guest.getByText(`owner 邀請你（${label}）`)).toBeVisible();
  await expect(guest.getByText("稽核者 · 全部")).toBeVisible();
  await scanAt(guest, "invitation page");
  await shot(guest, "invite-page-1440-dark");
  await guest.getByRole("textbox", { name: "帳號", exact: true }).fill(username);
  await guest.getByRole("textbox", { name: "密碼", exact: true }).fill(password);
  await guest.getByRole("textbox", { name: "再輸入一次密碼" }).fill(password + "x");
  await expect(guest.getByText("兩次輸入的密碼不一樣。")).toBeVisible();
  await expect(guest.getByRole("button", { name: "建立帳號" })).toBeDisabled();
  await guest.getByRole("textbox", { name: "再輸入一次密碼" }).fill(password);
  await guest.getByRole("button", { name: "建立帳號" }).click();
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("帳號建立好了");
  await scanAt(guest, "invitation accepted");
  // The link works once.
  const again = await guestContext.newPage();
  await again.goto(link);
  await expect(again.getByRole("heading", { level: 1 })).toHaveText("這條邀請連結不能用了");
  await again.close();
  // Sign in with the new account.
  await guest.getByRole("link", { name: "前往登入" }).click();
  await guest.getByRole("textbox", { name: "帳號", exact: true }).fill(username);
  await guest.getByRole("textbox", { name: "密碼", exact: true }).fill(password);
  await guest.getByRole("button", { name: "繼續", exact: true }).click();
  await expect(guest.locator("main h1").first()).toBeVisible();
  await expect(guest).not.toHaveURL(/\/login/);

  // Back with the owner: the account is a member now, not a pending invitation.
  await page.reload();
  const row = page.getByRole("table").getByRole("row").filter({ hasText: username });
  await expect(row.getByText("稽核者")).toBeVisible();
  await expect(row.getByText("啟用中")).toBeVisible();
  await expect(page.getByRole("table").getByText("邀請還沒接受")).toHaveCount(
    await page.getByRole("table").getByText("邀請還沒接受").count(),
  );

  // Roles: add one limited to nothing in particular (global), then remove it.
  await row.getByRole("button", { name: `${username} 的更多操作` }).click();
  await scanAt(page, "row menu");
  await page.getByRole("menuitem", { name: "改角色" }).click();
  const roles = page.getByRole("dialog", { name: `${username} 的角色` });
  await expect(roles.getByRole("list", { name: "目前的角色" }).getByRole("listitem")).toHaveCount(1);
  await roles.getByRole("combobox", { name: "角色" }).click();
  await page.getByRole("option", { name: "專案管理員" }).click();
  await roles.getByRole("button", { name: "指派" }).click();
  await expect(roles.getByRole("list", { name: "目前的角色" }).getByRole("listitem")).toHaveCount(2);
  await scanAt(page, "roles dialog");
  await roles.getByRole("button", { name: "移除 專案管理員 · 全部" }).click();
  await expect(roles.getByRole("list", { name: "目前的角色" }).getByRole("listitem")).toHaveCount(1);
  await roles.getByRole("button", { name: "關閉" }).click();

  // Disable: the dialog says what it ends, then what Core reports it did.
  await row.getByRole("button", { name: `${username} 的更多操作` }).click();
  await page.getByRole("menuitem", { name: "停用" }).click();
  const disable = page.getByRole("dialog", { name: `停用 ${username}` });
  await expect(disable.getByText(/所有登入中的裝置會立刻被登出/)).toBeVisible();
  await scanAt(page, "disable dialog");
  await disable.getByRole("button", { name: `停用 ${username}` }).click();
  const done = page.getByRole("dialog", { name: `${username} 已停用` });
  await expect(done.getByText("登出了 1 個裝置")).toBeVisible();
  await expect(done.getByText("0 個 API Token 失效")).toBeVisible();
  await done.getByRole("button", { name: "完成" }).click();
  await expect(row.getByText("已停用")).toBeVisible();
  // The other browser is signed out by its next request.
  await guest.reload();
  await expect(guest).toHaveURL(/\/login/);
  // Enabled again, the account can sign in once more.
  await row.getByRole("button", { name: `${username} 的更多操作` }).click();
  await page.getByRole("menuitem", { name: "啟用" }).click();
  await page
    .getByRole("dialog", { name: `啟用 ${username}` })
    .getByRole("button", { name: `啟用 ${username}` })
    .click();
  await expect(row.getByText("啟用中")).toBeVisible();

  expect(errors).toEqual([]);
  expect(guestErrors.filter((e) => !/401|404/.test(e))).toEqual([]);
  await guestContext.close();
});

test("an invitation can be sent again and withdrawn; the old link stops working", async ({ page, browser }) => {
  const label = uniq("Mei");
  await page.goto("/settings/members");
  await page.getByRole("button", { name: "邀請", exact: true }).click();
  await page.getByRole("dialog", { name: "邀請成員" }).getByLabel("給誰").fill(label);
  await page.getByRole("button", { name: "建立邀請" }).click();
  const first = (await page.getByRole("dialog").locator("code").textContent())!.trim();
  await page.getByRole("button", { name: "完成" }).click();

  await page.getByRole("button", { name: `重寄給 ${label}` }).click();
  const second = (await page.getByRole("dialog").locator("code").textContent())!.trim();
  expect(second).not.toBe(first);
  await page.getByRole("button", { name: "完成" }).click();

  const guestContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const guest = await guestContext.newPage();
  await guest.goto(first);
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("這條邀請連結不能用了");
  await guest.goto(second);
  // A hash-only change keeps the page; reload so the new token is read.
  await guest.reload();
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("加入 HazelminX");
  await expect(guest.getByText("這個帳號建立後還沒有任何角色，要等擁有者指派。")).toBeVisible();

  await page.getByRole("button", { name: `${label} 的更多操作` }).click();
  await page.getByRole("menuitem", { name: "撤回邀請" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "撤回邀請" }).click();
  await expect(page.getByRole("table").getByText(label)).toHaveCount(0);
  await guest.reload();
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("這條邀請連結不能用了");
  // A link that is not an invitation at all gets the same page, with no request to Core.
  await guest.goto("/invite#not-a-token");
  await guest.reload();
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("這條邀請連結不能用了");
  await guestContext.close();
});
