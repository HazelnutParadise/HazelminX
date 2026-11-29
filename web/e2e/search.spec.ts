import { expect, request, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { BASE_URL, call, createUser, enrollTotp, OWNER_STATE, signedInContext } from "./core";
import { scanIssues, watchErrors } from "./scan";

/**
 * ⌘K search (ticket 017.2, UI-004) against the real Core: what the owner finds, and that an account without
 * the permission gets the same answer for a name that exists as for one that does not.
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

test("search finds a project and its environment for the owner, and nothing for an account that may not read it", async ({
  page,
  browser,
}) => {
  const errors = watchErrors(page);
  // A name no other test uses, so the results are this test's own.
  const name = `srch-${randomBytes(3).toString("hex")}`;
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  const created = (await call(owner, "POST", "/projects", {
    name,
    displayName: "Search fixture",
    description: "",
  })) as {
    project: { id: string };
  };
  const env = (await call(owner, "POST", `/projects/${created.project.id}/environments`, {
    name: "production",
    description: "",
  })) as { environment: { id: string } };
  await owner.dispose();

  await page.goto("/");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  const input = page.getByRole("combobox", { name: "搜尋或下指令" });
  await input.fill(name);
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option", { name: new RegExp(`^${name}`) }).first()).toContainText(
    "專案 · Search fixture",
  );
  await expect(list.getByRole("option", { name: `${name} / production` })).toContainText("環境");
  await shot(page, "search-results");
  await shot(page, "search-results", 360);
  await scanAt(page, "search panel with results");
  // Checked here, before leaving: the environment has no Compose unit, and the page it opens asks for one
  // and gets an honest 404, which the browser logs.
  expect(errors).toEqual([]);
  await list.getByRole("option", { name: `${name} / production` }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${created.project.id}/${env.environment.id}$`));

  // A host operator has no project permission. Through the API the project's name, its ID and its
  // environment answer exactly like a name that does not exist.
  // The role must enrol a second factor before it may call anything.
  const other = await signedInContext(browser, await enrollTotp(await createUser("host_operator", "srch")));
  try {
    const ask = async (q: string) => {
      const res = await other.request.get(`/management/v1/search?q=${encodeURIComponent(q)}`);
      expect(res.status(), q).toBe(200);
      return (await res.text()).replaceAll(q, "");
    };
    const missing = await ask("zz-no-such-name");
    for (const q of [name, created.project.id, env.environment.id, "Search fixture", `${name} / production`]) {
      expect(await ask(q), q).toBe(missing);
    }
    const theirs = await other.newPage();
    await theirs.goto("/");
    await theirs.getByRole("heading", { level: 1 }).waitFor();
    await theirs.keyboard.press("ControlOrMeta+k");
    await theirs.getByRole("combobox", { name: "搜尋或下指令" }).fill(name);
    await expect(theirs.getByText("沒有符合的結果")).toBeVisible();
    await expect(theirs.getByRole("option")).toHaveCount(0);
  } finally {
    await other.close();
  }
});
