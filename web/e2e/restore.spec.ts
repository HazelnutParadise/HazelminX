import { expect, request, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { BASE_URL, call, OWNER_STATE } from "./core";
import { scanIssues, seedPrefs, watchErrors } from "./scan";

/**
 * The deployment history with 回到這版 (ticket 046.2). The unit is real; the history is a fixture, because a
 * real deployment needs a host with Docker. The plan request goes to the real Core, which knows none of the
 * fixture's deployments: its refusal is shown and nothing else happens.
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

test.beforeEach(async ({ page }) => {
  await seedPrefs(page, { mode: "dark", lang: "zh-TW" });
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("the history marks the running revision, offers 回到這版 on earlier healthy ones, and shows Core's refusal", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const name = `rst-${randomBytes(3).toString("hex")}`;
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  try {
    const pid = (
      (await call(owner, "POST", "/projects", { name, displayName: "", description: "" })) as {
        project: { id: string };
      }
    ).project.id;
    const eid = (
      (await call(owner, "POST", `/projects/${pid}/environments`, { name: "production", description: "" })) as {
        environment: { id: string };
      }
    ).environment.id;
    const unit = (
      (await call(owner, "POST", `/projects/${pid}/environments/${eid}/compose`, {
        name: "app",
        mainFile: "compose.yaml",
        extraFiles: [],
        profiles: [],
        workingDir: "",
        source: "editor",
        files: [{ path: "compose.yaml", content: COMPOSE, secret: false }],
      })) as { unit: { id: string; composeProject: string } }
    ).unit;
    const dep = (over: Record<string, unknown>) => ({
      unitId: unit.id,
      unitVersion: 1,
      composeProject: unit.composeProject,
      manifestDigest: "a".repeat(64),
      nodeId: "node_x",
      engineEnvironmentId: "env:/var/run/docker.sock",
      state: "succeeded",
      result: { containers: [{ name: `${unit.composeProject}-web-1`, state: "running" }] },
      createdBy: "u1",
      startedAt: "2026-11-29T03:05:00Z",
      finishedAt: "2026-11-29T03:06:10Z",
      ...over,
    });
    await page.route(`**/management/v1/projects/${pid}/environments/${eid}/compose/deployments`, (route) =>
      route.fulfill({
        json: {
          deployments: [
            // A restore carries the revision it brought back.
            dep({ id: "dep_4", jobId: "job_4", revision: "job_1", restoredFrom: "dep_1" }),
            dep({ id: "dep_3", jobId: "job_3", revision: "job_3" }),
            dep({
              id: "dep_2",
              jobId: "job_2",
              revision: "job_2",
              state: "failed",
              errorCode: "X",
              errorMessage: "unhealthy",
              rolledBackTo: "dep_1",
              result: {},
            }),
            dep({ id: "dep_1", jobId: "job_1", revision: "job_1" }),
          ],
        },
      }),
    );
    await page.goto(`/projects/${pid}/${eid}/deploys`);
    const history = page.getByRole("region", { name: /^部署紀錄/ });
    // Rows are newest first: the restore, the third deployment, the failed second one, the first.
    const rows = history.getByRole("row");
    const [restored, third, failed, first] = [rows.nth(1), rows.nth(2), rows.nth(3), rows.nth(4)];
    await expect(restored).toContainText("目前");
    await expect(restored).toContainText("還原：回到 job_1");
    await expect(restored.getByRole("button", { name: /回到修訂版/ })).toHaveCount(0);
    await expect(failed).toContainText("已回到 job_1");
    await expect(failed.getByRole("button", { name: /回到修訂版/ })).toHaveCount(0);
    // The first deployment's revision is the one running again: nothing to restore there.
    await expect(first.getByRole("button", { name: /回到修訂版/ })).toHaveCount(0);
    await expect(third.getByRole("button", { name: "回到修訂版 job_3" })).toBeVisible();
    await scanAt(page, "deployment history with restore");
    await shot(page, "restore-history");
    await shot(page, "restore-history", 360);

    // The real Core has no such deployment: it says so, and the page shows it instead of a plan.
    await third.getByRole("button", { name: "回到修訂版 job_3" }).click();
    await expect(history.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("region", { name: /^還原計畫/ })).toHaveCount(0);
    await scanAt(page, "restore refused");
    await shot(page, "restore-refused");
  } finally {
    await owner.dispose();
  }
  // The 404 is Core's answer to the plan request, and the unit has no host yet.
  expect(errors.filter((e) => !e.includes("status of 404"))).toEqual([]);
});
