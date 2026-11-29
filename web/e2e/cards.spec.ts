import { expect, request, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { BASE_URL, call, enrollAs, fakeHost, OWNER_STATE } from "./core";
import { scanIssues, watchErrors } from "./scan";

/**
 * Tables as cards on a phone (ticket 017.9): the project table, the members table and the host list, against
 * the real Core. A card shows every column with its name, holds the row's actions, and needs no sideways
 * scrolling.
 */

const PHONE = { width: 360, height: 800 };

async function scanBoth(page: Page, label: string) {
  for (const mode of ["dark", "light"] as const) {
    await page.evaluate((m) => document.documentElement.setAttribute("data-mode", m), mode);
    expect(await scanIssues(page), `${label} @360 ${mode}`).toEqual([]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-mode", "dark"));
}

async function shot(page: Page, name: string) {
  if (!process.env.HAZELMINX_E2E_SHOTS) return;
  await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/${name}-360.png`, fullPage: true });
}

/** Every cell of the row sits inside the viewport, and its column name is drawn in front of the value. */
async function expectCard(page: Page, row: ReturnType<Page["locator"]>, labels: string[]) {
  await expect(row).toBeVisible();
  const box = (await row.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width + 0.5);
  for (const label of labels) {
    const cell = row.locator(`td[data-label="${label}"]`);
    await expect(cell).toBeVisible();
    const before = await cell.evaluate((el) => getComputedStyle(el, "::before").content);
    expect(before, label).toContain(label);
    const cb = (await cell.boundingBox())!;
    expect(cb.x + cb.width, `${label} fits`).toBeLessThanOrEqual(PHONE.width + 0.5);
  }
  // The header row is not drawn: each card names its own columns.
  expect(await page.locator("table.hx-cards-sm thead").first().isVisible()).toBe(false);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize(PHONE);
});

test("the project table is cards on a phone, with every column named", async ({ page }) => {
  const errors = watchErrors(page);
  const name = `card-${randomBytes(3).toString("hex")}`;
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  const p = (await call(owner, "POST", "/projects", { name, displayName: "", description: "Card fixture" })) as {
    project: { id: string };
  };
  await call(owner, "POST", `/projects/${p.project.id}/environments`, { name: "production", description: "" });
  await owner.dispose();
  await page.goto("/projects");
  const row = page.locator("table.hx-projects tbody tr", { hasText: name });
  await expectCard(page, row, ["環境", "說明", "建立時間"]);
  // The description is hidden in the table at this width and comes back in the card.
  await expect(row).toContainText("Card fixture");
  await expect(row.getByRole("link", { name: "production" })).toBeVisible();
  await scanBoth(page, "projects as cards");
  await shot(page, "cards-projects");
  expect(errors).toEqual([]);
});

test("the members table is cards on a phone, with the row's actions inside the card", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/settings/members");
  const row = page.locator("table.hx-members.hx-cards-sm tbody tr").first();
  await expectCard(page, row, ["角色", "能管什麼", "狀態"]);
  const actions = row.getByRole("button");
  expect(await actions.count()).toBeGreaterThan(0);
  for (const b of await actions.all()) {
    const bb = (await b.boundingBox())!;
    expect(bb.x).toBeGreaterThanOrEqual(0);
    expect(bb.x + bb.width).toBeLessThanOrEqual(PHONE.width + 0.5);
    expect(bb.height).toBeGreaterThanOrEqual(43.5);
  }
  await scanBoth(page, "members as cards");
  await shot(page, "cards-members");
  expect(errors).toEqual([]);
});

test("the host list is cards on a phone: status, last contact, certificate and what is pending", async ({ page }) => {
  const errors = watchErrors(page);
  const name = `card-host-${randomBytes(3).toString("hex")}`;
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  const made = (await call(owner, "POST", "/node-enrollments", { name })) as {
    enrollment: { id: string };
    code: string;
  };
  expect((await enrollAs(fakeHost(), made.code)).status).toBe(202);
  await call(owner, "POST", `/node-enrollments/${made.enrollment.id}/approve`, {});
  await owner.dispose();
  await page.goto(`/nodes?q=${encodeURIComponent(name)}`);
  const row = page.locator("table.hx-hosts tbody tr", { hasText: name });
  await expectCard(page, row, ["狀態", "最後聯絡", "憑證", "待送出"]);
  // The row's menu is in the card and opens.
  await row.getByRole("button", { name: `${name} 的更多操作` }).click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await scanBoth(page, "hosts as cards");
  await shot(page, "cards-hosts");
  expect(errors).toEqual([]);
});
