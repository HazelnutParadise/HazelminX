import { expect, request, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { BASE_URL, call, OWNER_STATE } from "./core";
import { scanIssues, seedPrefs, watchErrors } from "./scan";

/**
 * Managing a project and its environments (ticket 044.4) against the real Core: the editor asks before an
 * unsaved edit is left, the Compose unit is removed from HazelminX, and an environment and the project are
 * renamed and deleted in the order Core allows.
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

test("unsaved edits are asked about; the unit, the environments and the project are removed in the order Core allows", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const name = `mng-${randomBytes(3).toString("hex")}`;
  const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
  try {
    const pid = (
      (await call(owner, "POST", "/projects", { name, displayName: "", description: "" })) as {
        project: { id: string };
      }
    ).project.id;
    const mk = async (env: string) =>
      (
        (await call(owner, "POST", `/projects/${pid}/environments`, { name: env, description: "" })) as {
          environment: { id: string };
        }
      ).environment.id;
    const prod = await mk("production");
    const stag = await mk("staging");
    await call(owner, "POST", `/projects/${pid}/environments/${prod}/compose`, {
      name: "app",
      mainFile: "compose.yaml",
      extraFiles: [],
      profiles: [],
      workingDir: "",
      source: "editor",
      files: [{ path: "compose.yaml", content: COMPOSE, secret: false }],
    });

    // An edit that was not saved: opening another environment asks first.
    await page.goto(`/projects/${pid}/${prod}/compose`);
    await expect(page.getByRole("heading", { name: "編輯 Compose" })).toBeVisible();
    await page.getByLabel("compose.yaml 的內容").fill(COMPOSE + "# mine\n");
    const tabs = page.getByRole("navigation", { name: "環境" });
    await tabs.getByRole("link", { name: /^staging/ }).click();
    const ask = page.getByRole("dialog", { name: "還有沒儲存的修改" });
    await expect(ask).toBeVisible();
    await scanAt(page, "leave question");
    await shot(page, "manage-leave");
    await shot(page, "manage-leave", 360);
    await ask.getByRole("button", { name: "繼續編輯" }).click();
    await expect(ask).toHaveCount(0);
    await expect(page.getByLabel("compose.yaml 的內容")).toHaveValue(COMPOSE + "# mine\n");
    await tabs.getByRole("link", { name: /^staging/ }).click();
    await ask.getByRole("button", { name: "離開，不儲存" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${pid}/${stag}$`));
    // Nothing was saved over the stored file.
    const kept = (await call(owner, "GET", `/projects/${pid}/environments/${prod}/compose`)) as {
      unit: { files: { content: string }[] };
    };
    expect(kept.unit.files[0]!.content).toBe(COMPOSE);

    // The environment with a unit cannot be deleted yet; the menu offers to remove the unit.
    await page.goto(`/projects/${pid}/${prod}`);
    await page.getByRole("button", { name: "環境 production 的更多操作" }).click();
    await expect(page.getByRole("menuitem", { name: "移除 Compose" })).toBeVisible();
    // The menu fades in; the picture is of the settled menu.
    await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
    await shot(page, "manage-menu");
    await page.getByRole("menuitem", { name: "刪除環境" }).click();
    const delEnv = page.getByRole("dialog", { name: "刪除環境 production？" });
    await expect(delEnv.getByText("先移除 Compose 才能刪環境")).toBeVisible();
    await expect(delEnv.getByRole("button", { name: "刪除", exact: true })).toBeDisabled();
    await scanAt(page, "delete environment blocked");
    await shot(page, "manage-delete-blocked");
    await delEnv.getByRole("button", { name: "取消" }).click();

    await page.getByRole("button", { name: "環境 production 的更多操作" }).click();
    await page.getByRole("menuitem", { name: "移除 Compose" }).click();
    const rm = page.getByRole("dialog", { name: /^移除 Compose / });
    await expect(rm.getByText("主機上的容器、映像與資料不會被動到")).toBeVisible();
    await scanAt(page, "remove unit");
    await shot(page, "manage-remove-unit");
    await shot(page, "manage-remove-unit", 360);
    await expect(rm.getByRole("button", { name: "移除", exact: true })).toBeDisabled();
    const unitName = ((await rm.getByRole("heading").textContent()) ?? "")
      .replace(/^移除 Compose /, "")
      .replace(/？$/, "");
    await rm.getByLabel(`輸入 ${unitName} 確認`).fill(unitName);
    await rm.getByRole("button", { name: "移除", exact: true }).click();
    await expect(page.getByRole("heading", { name: "匯入 Compose" })).toBeVisible();
    expect((await owner.get(`/management/v1/projects/${pid}/environments/${prod}/compose`)).status()).toBe(404);

    // Now the environment can go.
    await page.getByRole("button", { name: "環境 production 的更多操作" }).click();
    await page.getByRole("menuitem", { name: "刪除環境" }).click();
    await shot(page, "manage-delete-env");
    await delEnv.getByRole("button", { name: "刪除", exact: true }).click();
    await expect(tabs.getByRole("link", { name: /^production/ })).toHaveCount(0);

    // Rename the remaining environment and the project.
    await page.getByRole("button", { name: "環境 staging 的更多操作" }).click();
    await page.getByRole("menuitem", { name: "改名與說明" }).click();
    const editEnv = page.getByRole("dialog", { name: "修改環境 staging" });
    await editEnv.getByLabel("環境名稱").fill("preview");
    await scanAt(page, "rename environment");
    await shot(page, "manage-rename-env");
    await editEnv.getByRole("button", { name: "儲存" }).click();
    await expect(tabs.getByRole("link", { name: /^preview/ })).toBeVisible();

    const renamed = `${name}-2`;
    await page.getByRole("button", { name: `${name} 的更多操作` }).click();
    await page.getByRole("menuitem", { name: "改名與說明" }).click();
    const editProject = page.getByRole("dialog", { name: `修改專案 ${name}` });
    await editProject.getByLabel("專案名稱").fill(renamed);
    await editProject.getByRole("button", { name: "儲存" }).click();
    await expect(page.getByRole("heading", { level: 1, name: renamed })).toBeVisible();

    // The project still has an environment: Core would refuse, and the dialog says so before asking.
    await page.getByRole("button", { name: `${renamed} 的更多操作` }).click();
    await page.getByRole("menuitem", { name: "刪除專案" }).click();
    const delProject = page.getByRole("dialog", { name: `刪除專案 ${renamed}？` });
    await expect(delProject.getByText("這個專案還有 1 個環境")).toBeVisible();
    await delProject.getByRole("button", { name: "取消" }).click();
    await page.getByRole("button", { name: "環境 preview 的更多操作" }).click();
    await page.getByRole("menuitem", { name: "刪除環境" }).click();
    const delPreview = page.getByRole("dialog", { name: "刪除環境 preview？" });
    await delPreview.getByRole("button", { name: "刪除", exact: true }).click();
    await expect(page.getByText("這個專案還沒有環境")).toBeVisible();

    await page.getByRole("button", { name: `${renamed} 的更多操作` }).click();
    await page.getByRole("menuitem", { name: "刪除專案" }).click();
    await scanAt(page, "delete project");
    await shot(page, "manage-delete-project");
    await delProject.getByRole("button", { name: "刪除", exact: true }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByRole("link", { name: renamed, exact: true })).toHaveCount(0);
    expect((await owner.get(`/management/v1/projects/${pid}`)).status()).toBe(404);
  } finally {
    await owner.dispose();
  }
  // The 404s are Core's answer for an environment without a unit, which is how the page learns it.
  expect(errors.filter((e) => !e.includes("status of 404"))).toEqual([]);
});
