import { expect, request, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { BASE_URL, call, OWNER_STATE } from "./core";
import { scanIssues, watchErrors } from "./scan";

/**
 * 活動 › 待批准 (ticket 016.2) against the real Core: a deployment plan that waits for an approval is listed,
 * and its row opens the plan where it is approved.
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
  await page.screenshot({ path: `${process.env.HAZELMINX_E2E_SHOTS}/${name}-${width}.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
}

// A privileged container is a high-risk finding: the plan waits for an owner.
const COMPOSE = "services:\n  web:\n    image: nginx:1.27\n    privileged: true\n";

test("a plan awaiting approval is listed under 活動 › 待批准 and opens where it is approved", async ({ page }) => {
  const errors = watchErrors(page);
  const name = `appr-${randomBytes(3).toString("hex")}`;
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  const p = (await call(owner, "POST", "/projects", { name, displayName: "", description: "" })) as {
    project: { id: string };
  };
  const pid = p.project.id;
  const e = (await call(owner, "POST", `/projects/${pid}/environments`, { name: "production", description: "" })) as {
    environment: { id: string };
  };
  const eid = e.environment.id;
  await call(owner, "POST", `/projects/${pid}/environments/${eid}/compose`, {
    name: "app",
    mainFile: "compose.yaml",
    extraFiles: [],
    profiles: [],
    workingDir: "",
    source: "editor",
    files: [{ path: "compose.yaml", content: COMPOSE, secret: false }],
  });
  const made = (await call(owner, "POST", "/change-plans", {
    kind: "compose.deploy",
    params: { projectId: pid, environmentId: eid },
  })) as { plan: { id: string; state: string; summary: string } };
  expect(made.plan.state).toBe("awaiting_approval");

  await page.goto("/activity");
  await page.getByRole("link", { name: "待批准" }).click();
  await expect(page).toHaveURL(/\/activity\/approvals$/);
  const row = page.locator("table.hx-approvals tbody tr", { hasText: name });
  await expect(row).toContainText("高風險");
  await expect(row).toContainText("要擁有者批准");
  await scanAt(page, "approvals list");
  await shot(page, "approvals");
  await shot(page, "approvals", 360);
  expect(errors).toEqual([]);

  await row.getByRole("link", { name: /查看/ }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${pid}/${eid}/deploys\\?plan=${made.plan.id}$`));
  await expect(page.getByRole("region", { name: /^部署計畫/ })).toBeVisible();

  // Once withdrawn it no longer waits, and leaves the list.
  await call(owner, "POST", `/change-plans/${made.plan.id}/withdraw`, { reason: "e2e" });
  await owner.dispose();
  await page.goto("/activity/approvals");
  await expect(page.locator("main")).toContainText(/等待批准|沒有等待批准的變更/);
  await expect(page.locator("table.hx-approvals tbody tr", { hasText: name })).toHaveCount(0);
});
