import { expect, test, type Page, type Route } from "@playwright/test";
import { scanIssues, watchErrors } from "./scan";

/**
 * GitHub connections and the repository picker (tickets 047.2, 048.2).
 *
 * Against the real Core: an empty account, the guided App creation refused without a public address, and the
 * callback page refusing an authorization Core does not know. Core reaches only api.github.com, which a test
 * run cannot use, so the screens that need GitHub data answer /management/v1/github/* from fixtures shaped
 * like Core's responses (core/internal/api/github*.go); sign-in, the shell and every other call stay real.
 */

const NOW = new Date().toISOString();
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SECRET = "github_pat_11E2E_never_shown";
const caps = { repoRead: "yes", webhook: "no", statusWrite: "no", contentsWrite: "no", orgAdmin: "no", polling: true };
const conn = (over: Record<string, unknown>) => ({
  id: "ghc_1",
  name: "hazelnut",
  kind: "app-installation",
  host: "github.com",
  appId: "gha_1",
  account: { id: 1001, login: "hazelnut", type: "Organization" },
  installationId: 77,
  repositorySelection: "all",
  tokenType: "installation",
  scopes: null,
  permissions: { contents: "read", metadata: "read" },
  events: null,
  capabilities: caps,
  state: "active",
  ownerUserId: "u1",
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const CONNECTIONS = [
  conn({}),
  conn({
    id: "ghc_2",
    name: "hazelnut-bot",
    kind: "pat",
    appId: undefined,
    installationId: undefined,
    repositorySelection: undefined,
    account: { id: 2002, login: "hazeInut", type: "User" },
    tokenType: "fine-grained",
    accessExpiresAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
  }),
  conn({
    id: "ghc_3",
    name: "tim-lai",
    kind: "app-user",
    installationId: undefined,
    account: { id: 3003, login: "tim-lai", type: "User" },
    state: "needs-reauth",
    stateReason: "installation suspended on GitHub",
  }),
];
const repo = (over: Record<string, unknown>) => ({
  id: 501,
  fullName: "hazelnut/report",
  name: "report",
  owner: { id: 1001, login: "hazelnut", type: "Organization" },
  private: true,
  visibility: "private",
  archived: false,
  disabled: false,
  fork: false,
  defaultBranch: "main",
  htmlUrl: "https://github.com/hazelnut/report",
  pushedAt: NOW,
  sizeKb: 1,
  push: true,
  admin: false,
  connectionId: "ghc_1",
  connectionName: "hazelnut",
  connectionKind: "app-installation",
  connectionState: "active",
  seenAt: NOW,
  ...over,
});
const REPOS = [
  repo({}),
  repo({ connectionId: "ghc_2", connectionName: "hazelnut-bot", connectionKind: "pat" }),
  repo({ id: 502, fullName: "hazelnut/legacy-landing-page-with-a-long-name", archived: true, stale: true }),
];
const commit = { sha: SHA, message: "fix: keep logs", author: "tim", date: NOW };
const list = (items: unknown[]) => ({
  items,
  page: { limit: 200, total: items.length, capped: false, timedOut: false },
});

/** Answers the GitHub routes from fixtures; anything else goes to the real Core. */
async function fakeGitHub(page: Page, seen: string[] = []) {
  await page.route("**/management/v1/github/**", async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    seen.push(`${req.method()} ${url.pathname}${url.search} ${req.postData() ?? ""}`);
    const p = url.pathname.replace("/management/v1/github", "");
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (p === "/connections" && req.method() === "GET") return json(list(CONNECTIONS));
    if (p === "/connections" && req.method() === "POST")
      return json(
        {
          connection: conn({
            id: "ghc_9",
            name: "new",
            kind: "pat",
            account: { id: 9, login: "new-user", type: "User" },
          }),
        },
        201,
      );
    if (p === "/apps") return json(list([]));
    if (p === "/repositories") return json(list(REPOS));
    if (p.endsWith("/repositories/sync")) {
      const id = p.split("/")[2];
      return json({
        sync:
          id === "ghc_1"
            ? {
                connectionId: id,
                state: "partial",
                complete: false,
                repositories: 120,
                sources: [
                  {
                    key: "org:acme",
                    kind: "org",
                    login: "acme",
                    state: "failed",
                    repositories: 0,
                    error: "SAML enforced",
                  },
                ],
              }
            : { connectionId: id, state: "complete", complete: true, repositories: 3, sources: [] },
      });
    }
    if (p.endsWith("/branches")) return json({ items: [{ name: "main", sha: SHA }], page: { limit: 100 } });
    if (p.endsWith("/tags")) return json({ items: [], page: { limit: 100 } });
    if (p.endsWith("/resolve")) return json({ resolved: { ref: "main", defaultBranch: "main", commit } });
    if (p.endsWith("/compose-files"))
      return json({
        compose: {
          ref: SHA,
          defaultBranch: "main",
          commit,
          state: "several",
          truncated: false,
          projects: [
            { directory: "", files: ["compose.yaml", "compose.override.yaml"], ignored: ["docker-compose.yml"] },
            { directory: "deploy/prod", files: ["compose.yaml"] },
          ],
        },
      });
    if (p.endsWith("/contents"))
      return json({
        directory: {
          ref: SHA,
          defaultBranch: "main",
          commit,
          path: "",
          entries: [
            { name: "deploy", path: "deploy", type: "dir", size: 0 },
            { name: "compose.yaml", path: "compose.yaml", type: "file", size: 120 },
          ],
        },
      });
    return json({ code: "NOT_FOUND", message: "not found" }, 404);
  });
}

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
  await page.setViewportSize({ width: 1440, height: 900 });
}

const h1 = (page: Page) => page.locator("main h1");

test.describe("against the real Core", () => {
  test("an account without connections sees the empty list and the App section", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/settings/connections");
    await expect(h1(page)).toHaveText("連線");
    await expect(page.getByRole("link", { name: "連線", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText("還沒有連線。")).toBeVisible();
    await expect(page.getByText("還沒有 App。")).toBeVisible();
    await page.getByRole("button", { name: /連結 GitHub/ }).click();
    await expect(page.getByRole("dialog").getByText(/還沒有可用的 GitHub App/)).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
    await scanAt(page, "connections empty");
    expect(errors).toEqual([]);
  });

  test("guided App creation needs a public address, and the screen says what to do instead", async ({ page }) => {
    await page.goto("/settings/connections");
    await page.getByRole("button", { name: "新增 App" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/都不選也能部署/)).toBeVisible();
    await dialog.getByRole("button", { name: "前往 GitHub 建立" }).click();
    await expect(dialog.getByText(/沒有設定公開位址.*改貼 PAT/)).toBeVisible();
    await expect(page).toHaveURL(/\/settings\/connections$/);
  });

  test("a callback Core does not know changes nothing and leaves no code in the address", async ({ page }) => {
    await page.goto("/sources/github/callback?code=e2e-code&state=e2e-unknown-state");
    await expect(h1(page)).toHaveText("GitHub 授權");
    await expect(page.getByText("找不到這次授權，可能已被取消。請重新開始。")).toBeVisible();
    await expect(page.getByText("原有的連線都沒有改變。")).toBeVisible();
    expect(new URL(page.url()).search).toBe("");
    expect(
      await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])),
    ).not.toContain("e2e-code");
    await page.goto("/settings/connections");
    await expect(page.getByText("還沒有連線。")).toBeVisible();
  });

  test("a cancel on GitHub's side is reported as cancelled", async ({ page }) => {
    await page.goto("/sources/github/callback?error=access_denied&state=e2e-unknown-state");
    await expect(page.getByText("已在 GitHub 取消授權")).toBeVisible();
  });
});

test.describe("with GitHub data from fixtures", () => {
  test("connections show account IDs, expiry and why one needs authorizing; a PAT is never shown again", async ({
    page,
  }) => {
    const errors = watchErrors(page);
    const seen: string[] = [];
    await fakeGitHub(page, seen);
    await page.goto("/settings/connections");
    const rows = page.getByRole("table").first().getByRole("row");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(2)).toContainText("@hazeInut");
    await expect(rows.nth(2)).toContainText("ID 2002");
    await expect(rows.nth(2)).toContainText("快到期");
    await expect(rows.nth(3)).toContainText("App 安裝在 GitHub 上被停權。");
    await expect(rows.nth(3).getByRole("button", { name: "重新授權" })).toBeVisible();
    await scanAt(page, "connections");

    await page.getByRole("button", { name: /連結 GitHub/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "貼上 PAT" }).click();
    await dialog.getByLabel("Personal access token").fill(SECRET);
    await dialog.getByRole("button", { name: "驗證並儲存" }).click();
    await expect(dialog.getByText("已連結 @new-user")).toBeVisible();
    expect(await page.content()).not.toContain(SECRET);
    expect(page.url()).not.toContain(SECRET);
    expect(
      await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])),
    ).not.toContain(SECRET);
    expect(seen.filter((s) => s.includes(SECRET))).toHaveLength(1);
    expect(seen.find((s) => s.includes(SECRET))).toMatch(/^POST \/management\/v1\/github\/connections /);
    expect(errors).toEqual([]);
  });

  test("picking a repository through one connection, pinned to a commit, with the Compose file order", async ({
    page,
  }) => {
    const errors = watchErrors(page);
    const seen: string[] = [];
    await fakeGitHub(page, seen);
    await page.goto("/projects");
    await page.getByRole("link", { name: "從 GitHub 匯入" }).click();
    await expect(h1(page)).toHaveText("從 GitHub 匯入");
    await page.getByRole("button", { name: "挑選倉庫" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: /hazelnut\/report/ })).toHaveCount(2);
    await expect(dialog.getByText("部分完成")).toBeVisible();
    await expect(dialog.getByText("目前已載入 120 個")).toBeVisible();
    await expect(dialog.getByText("SAML enforced")).toBeVisible();
    await expect(dialog.getByText("已封存")).toBeVisible();
    await scanAt(page, "picker list");

    await dialog.getByRole("button", { name: "經 hazelnut-bot 選 hazelnut/report" }).click();
    await expect(dialog.getByText("0123456")).toBeVisible();
    await dialog.getByRole("button", { name: "/", exact: true }).click();
    await expect(dialog.getByText("compose.override.yaml")).toBeVisible();
    await dialog.getByText("瀏覽檔案").click();
    await expect(dialog.getByRole("button", { name: "deploy/", exact: true })).toBeVisible();
    await scanAt(page, "picker version");
    await dialog.getByRole("button", { name: "用這個" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("hazelnut-bot")).toBeVisible();
    await expect(page.getByText("0123456")).toHaveAttribute("title", SHA);
    expect(seen.some((s) => s.includes("/connections/ghc_1/repositories/501/"))).toBe(false);
    expect(errors).toEqual([]);
  });
});
