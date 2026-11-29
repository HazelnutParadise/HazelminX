import { expect, request, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { BASE_URL, call, OWNER_STATE } from "./core";
import { scanIssues, watchErrors } from "./scan";

/**
 * Purpose levels (ticket 017.6, ROB-005) against the real Core: an environment is labelled from its page, the
 * label is stored, and an unlabelled one shows no badge.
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

const COMPOSE = "services:\n  web:\n    image: nginx:1.27\n";

test("an environment is labelled production from its page; Core keeps the label and refuses a value that is not a level", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const name = `purp-${randomBytes(3).toString("hex")}`;
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  const created = (await call(owner, "POST", "/projects", { name, displayName: "", description: "" })) as {
    project: { id: string };
  };
  const pid = created.project.id;
  const env = (await call(owner, "POST", `/projects/${pid}/environments`, { name: "production", description: "" })) as {
    environment: { id: string; purpose: string };
  };
  const eid = env.environment.id;
  expect(env.environment.purpose).toBe("");
  // A unit, so the environment page shows its facts instead of the editor.
  await call(owner, "POST", `/projects/${pid}/environments/${eid}/compose`, {
    name: "app",
    mainFile: "compose.yaml",
    extraFiles: [],
    profiles: [],
    workingDir: "",
    source: "editor",
    files: [{ path: "compose.yaml", content: COMPOSE, secret: false }],
  });

  await page.goto(`/projects/${pid}/${eid}`);
  const row = page.locator(".hx-env-facts > div", { hasText: "用途等級" });
  await expect(row).toContainText("未標示");
  await expect(page.locator(".hx-purpose")).toHaveCount(0);
  await row.getByRole("button", { name: "標示用途" }).click();
  const dialog = page.getByRole("dialog", { name: "production 的用途等級" });
  await dialog.getByRole("combobox", { name: "用途等級" }).click();
  await page.getByRole("option", { name: "正式" }).click();
  await shot(page, "purpose-dialog");
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row.locator(".hx-purpose")).toHaveText(/正式/);
  // The level also sits next to the environment's name at the top of the page.
  await expect(page.getByRole("link", { name: /^production/ }).locator(".hx-purpose")).toHaveText(/正式/);
  await scanAt(page, "environment labelled production");
  await shot(page, "purpose-env");
  await shot(page, "purpose-env", 360);

  // What Core stored, read back through the API.
  const res = await owner.get(`/management/v1/projects/${pid}/environments/${eid}`);
  const stored = (await res.json()) as { environment: { purpose: string; version: number } };
  expect(stored.environment.purpose).toBe("production");
  // A value that is not a level is refused, and the label stays.
  const bad = await owner.fetch(`/management/v1/projects/${pid}/environments/${eid}`, {
    method: "PATCH",
    data: { purpose: "live" },
    headers: {
      "If-Match": res.headers()["etag"] ?? "",
      "X-CSRF-Token": (await owner.storageState()).cookies.find((c) => c.name === "hazelminx_csrf")?.value ?? "",
      Origin: new URL(BASE_URL).origin,
    },
  });
  expect(bad.status()).toBe(400);
  await owner.dispose();
  expect(errors).toEqual([]);
});
