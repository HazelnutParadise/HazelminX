import { randomBytes } from "node:crypto";
import { expect, request, test, type Page } from "@playwright/test";
import { BASE_URL, createUser, signedInContext } from "./core";
import { scanIssues, watchErrors } from "./scan";

/**
 * API tokens, changing one's own password and the account time zone against a real Core (ticket 015.3).
 * Password and time zone use an account made for the test, so the shared owner session stays as it is.
 */

const h1 = (page: Page) => page.locator("main h1").first();
const uniq = (p: string) => `${p}-${randomBytes(3).toString("hex")}`;

async function scanAt(page: Page, label: string) {
  for (const [width, mode] of [
    [1440, "dark"],
    [360, "dark"],
    [1440, "light"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((m) => document.documentElement.setAttribute("data-mode", m), mode);
    expect(await scanIssues(page), `${label} @${width} ${mode}`).toEqual([]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-mode", "dark"));
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("create a token, use it against the API, revoke it", async ({ page }) => {
  const errors = watchErrors(page);
  const name = uniq("deploy-bot");
  await page.goto("/settings/developer");
  await expect(h1(page)).toHaveText("開發者");
  await scanAt(page, "tokens list");

  await page.getByRole("button", { name: "新增", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新增 API Token" });
  await dialog.getByLabel("用途").fill(name);
  await expect(dialog.getByRole("button", { name: "建立" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "擁有者 · 全部" }).check();
  await scanAt(page, "new token dialog");
  if (process.env.HAZELMINX_E2E_SHOTS)
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/token-new-1440-dark.png` });
  await dialog.getByRole("button", { name: "建立" }).click();

  const created = page.getByRole("dialog", { name: `${name} 的 Token` });
  await expect(created.getByText("這個 Token 只顯示這一次，關掉後就看不到了。")).toBeVisible();
  const secret = (await created.locator("code").textContent())!.trim();
  expect(secret).toMatch(/^hzx_[A-Za-z0-9_-]{40,}$/);
  await scanAt(page, "created token dialog");
  await created.getByRole("button", { name: "完成" }).click();
  // Shown once: only its last four characters stay on the page.
  expect(await page.content()).not.toContain(secret);
  const row = page.getByRole("table").getByRole("row").filter({ hasText: name });
  await expect(row.getByText(`hzx_…${secret.slice(-4)}`)).toBeVisible();
  await expect(row.getByText("還沒用過")).toBeVisible();
  if (process.env.HAZELMINX_E2E_SHOTS)
    await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/tokens-1440-dark.png`, fullPage: true });

  // The token works against the API with no cookie, and not on the routes that belong to a browser session.
  // No cookies: request contexts otherwise inherit the owner's session, and a cookie wins over a token.
  const api = await request.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Authorization: `Bearer ${secret}` },
  });
  expect((await api.get("/management/v1/roles")).status()).toBe(200);
  expect((await api.get("/management/v1/users")).status()).toBe(200);
  expect((await api.get("/management/v1/tokens")).status()).toBe(403);
  await page.reload();
  await expect(page.getByRole("table").getByRole("row").filter({ hasText: name }).getByText("還沒用過")).toHaveCount(0);

  await page.getByRole("button", { name: `撤銷 ${name}` }).click();
  await page
    .getByRole("dialog", { name: `撤銷 ${name}` })
    .getByRole("button", { name: "撤銷 Token" })
    .click();
  await expect(page.getByRole("table").getByRole("row").filter({ hasText: name }).getByText("已撤銷")).toBeVisible();
  expect((await api.get("/management/v1/users")).status()).toBe(401);
  await api.dispose();
  expect(errors).toEqual([]);
});

test("change your own password: other devices are signed out, the old password stops working", async ({ browser }) => {
  const user = await createUser("auditor", "pw");
  const here = await signedInContext(browser, user);
  const elsewhere = await signedInContext(browser, user);
  const page = await here.newPage();
  const other = await elsewhere.newPage();
  const errors = watchErrors(page);
  const next = `new-${randomBytes(8).toString("hex")}`;

  await other.goto("/account/security");
  await expect(h1(other)).toContainText(user.username);
  await page.goto("/account/security/password");
  const form = page.locator("section", { has: page.getByRole("heading", { name: "密碼", exact: true }) });
  await scanAt(page, "password panel");
  await form.getByLabel("目前的密碼").fill("definitely-not-the-password");
  await form.getByLabel("新密碼", { exact: true }).fill(next);
  await form.getByLabel("再輸入一次新密碼").fill(next + "x");
  await expect(form.getByText("兩次輸入的新密碼不一樣。")).toBeVisible();
  await expect(form.getByRole("button", { name: "更改密碼" })).toBeDisabled();
  await form.getByLabel("再輸入一次新密碼").fill(next);
  await form.getByRole("button", { name: "更改密碼" }).click();
  await expect(form.getByText("目前的密碼不對。")).toBeVisible();
  // A refused attempt signs nobody out.
  await other.reload();
  await expect(h1(other)).toContainText(user.username);

  await form.getByLabel("目前的密碼").fill(user.password);
  await form.getByRole("button", { name: "更改密碼" }).click();
  await expect(form.getByText("密碼已更改。登出了 1 個其他裝置，撤銷了 0 個 API Token。")).toBeVisible();
  await scanAt(page, "password changed");
  // This device stays signed in; the other one is signed out.
  await page.reload();
  await expect(h1(page)).toContainText(user.username);
  await other.reload();
  await expect(other).toHaveURL(/\/login/);
  // The old password no longer signs in; the new one does.
  const api = await request.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] } });
  expect(
    (
      await api.post("/management/v1/auth/login", { data: { username: user.username, password: user.password } })
    ).status(),
  ).toBe(401);
  expect(
    (await api.post("/management/v1/auth/login", { data: { username: user.username, password: next } })).status(),
  ).toBe(200);
  await api.dispose();
  expect(errors.filter((e) => !/401/.test(e))).toEqual([]);
  await here.close();
  await elsewhere.close();
});

test("the account time zone is saved and survives a reload", async ({ browser }) => {
  const user = await createUser("auditor", "tz");
  const ctx = await signedInContext(browser, user);
  const page = await ctx.newPage();
  await page.goto("/account/security/display");
  const zone = page.getByRole("combobox", { name: "顯示時間的時區" });
  await expect(zone).toContainText("跟著這台裝置");
  await scanAt(page, "time zone panel");

  await page.getByRole("combobox", { name: "顯示時間的時區" }).click();
  await page.getByRole("option", { name: "Pacific/Kiritimati", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "顯示時間的時區" })).toContainText("Pacific/Kiritimati");
  await page.reload();
  await expect(page.getByRole("combobox", { name: "顯示時間的時區" })).toContainText("Pacific/Kiritimati");
  // The saved zone is what the session reports, so every page formats times with it (src/lib/time.test.ts).
  const session = (await (await ctx.request.get("/management/v1/auth/session")).json()) as {
    user: { timeZone: string };
  };
  expect(session.user.timeZone).toBe("Pacific/Kiritimati");
  await ctx.close();
});
