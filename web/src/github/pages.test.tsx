import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../app/App";
import { routes } from "../app/routes";
import { initI18n } from "../i18n";
import { apiError, fakeCore } from "../test/fakeCore";

beforeAll(() => {
  initI18n("zh-TW");
  window.matchMedia ??= (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const B = "/management/v1";
const G = `${B}/github`;
const NOW = "2026-11-29T12:00:00Z";
const ROLES = {
  roles: [
    { role: "owner", actions: ["*"] },
    { role: "project_admin", actions: ["projects:read", "projects:write", "projects:deploy"] },
    { role: "viewer", actions: ["projects:read"] },
  ],
};

function session(role: string) {
  return {
    status: 200,
    body: {
      kind: "session",
      user: {
        id: "u1",
        username: "tim",
        displayName: "",
        status: "active",
        createdAt: NOW,
        updatedAt: NOW,
        version: 1,
      },
      assignments: [{ id: "a1", userId: "u1", role, scope: { kind: "global", id: "*" }, createdAt: NOW }],
      secondFactorEnrollmentRequired: false,
    },
  };
}

const page = (items: unknown[], nextCursor?: string) => ({
  items,
  page: {
    limit: 200,
    queryCap: 10000,
    timeoutSeconds: 10,
    sort: "name",
    total: items.length,
    capped: false,
    timedOut: false,
    nextCursor,
  },
});
const caps = { repoRead: "yes", webhook: "no", statusWrite: "no", contentsWrite: "no", orgAdmin: "no", polling: true };
const connection = (over: Record<string, unknown>) => ({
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
  version: 3,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const org = connection({});
const pat = connection({
  id: "ghc_2",
  name: "hazelnut-bot",
  kind: "pat",
  account: { id: 2002, login: "hazeInut", type: "User" },
  installationId: undefined,
  repositorySelection: undefined,
  appId: undefined,
  tokenType: "fine-grained",
  accessExpiresAt: "2026-11-01T00:00:00Z",
});
const reauth = connection({
  id: "ghc_3",
  name: "tim-lai",
  kind: "app-user",
  account: { id: 3003, login: "tim-lai", type: "User" },
  installationId: undefined,
  state: "needs-reauth",
  stateReason: "GitHub refused the refresh: bad_refresh_token",
});
const app = {
  id: "gha_1",
  name: "HazelminX hazel",
  host: "github.com",
  appId: 12,
  slug: "hzx-hazel",
  clientId: "Iv1.abc",
  owner: { id: 1001, login: "hazelnut", type: "Organization" },
  htmlUrl: "https://github.com/apps/hzx-hazel",
  permissions: { contents: "read", metadata: "read" },
  events: [],
  source: "manifest",
  hasWebhookSecret: false,
  installUrl: "https://github.com/apps/hzx-hazel/installations/new",
  version: 1,
  createdBy: "u1",
  createdAt: NOW,
  updatedAt: NOW,
};

function core(role = "owner", over: Record<string, unknown> = {}) {
  return fakeCore({
    [`GET ${B}/auth/session`]: session(role),
    [`GET ${B}/roles`]: { status: 200, body: ROLES },
    [`GET ${G}/connections`]: { status: 200, body: page([org, pat, reauth]) },
    [`GET ${G}/apps`]: { status: 200, body: page([app]) },
    ...over,
  } as never);
}

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders status={{}}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

const SECRET = "github_pat_11AAAA_secretvalue";

describe("設定 › 連線", () => {
  it("tells similar accounts apart by login and ID, and shows why a connection needs authorizing (GH-T03, GH-T15)", async () => {
    core();
    renderAt("/settings/connections");
    const [table] = await screen.findAllByRole("table");
    await within(table!).findByText("@hazelnut");
    const rows = within(table!).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText("@hazelnut")).toBeInTheDocument();
    expect(within(rows[0]!).getByText(/ID 1001/)).toBeInTheDocument();
    expect(within(rows[0]!).getByText("可用")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("全部倉庫")).toBeInTheDocument();
    // An expired PAT is not usable, and its way back is rotating it.
    expect(within(rows[1]!).getByText("@hazeInut")).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/ID 2002/)).toBeInTheDocument();
    expect(within(rows[1]!).getByText("已到期")).toBeInTheDocument();
    expect(within(rows[1]!).queryByText("可用")).toBeNull();
    expect(within(rows[1]!).getByRole("button", { name: "輪替 PAT" })).toBeInTheDocument();
    // Core's reason in the interface language, its own text kept.
    expect(within(rows[2]!).getByText("需要重新授權")).toBeInTheDocument();
    expect(within(rows[2]!).getByText("GitHub 拒絕更新授權，請重新授權。")).toBeInTheDocument();
    expect(within(rows[2]!).getByText(/bad_refresh_token/)).toBeInTheDocument();
    expect(within(rows[2]!).getByRole("button", { name: "重新授權" })).toBeInTheDocument();
  });

  it("saves a PAT once and never shows it again (GH-T02)", async () => {
    const created = connection({ ...pat, id: "ghc_9", name: "tim", accessExpiresAt: "2027-06-01T00:00:00Z" });
    const c = core("owner", {
      [`POST ${G}/connections`]: { status: 201, body: { connection: created } },
    });
    const user = userEvent.setup();
    renderAt("/settings/connections");
    await user.click(await screen.findByRole("button", { name: /連結 GitHub/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/這份連線只屬於你（tim）/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "貼上 PAT" }));
    await user.type(within(dialog).getByLabelText("Personal access token"), SECRET);
    await user.click(within(dialog).getByRole("button", { name: "驗證並儲存" }));
    expect(await within(dialog).findByText("已連結 @hazeInut")).toBeInTheDocument();
    expect(c.callsTo(`POST ${G}/connections`)[0]!.body).toEqual({ name: "", token: SECRET });
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(c.calls.every((x) => !x.path.includes(SECRET) && !x.query.toString().includes(SECRET))).toBe(true);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("clears a refused PAT from the page too", async () => {
    core("owner", { [`POST ${G}/connections`]: apiError(422, "GITHUB_REJECTED") });
    const user = userEvent.setup();
    renderAt("/settings/connections");
    await user.click(await screen.findByRole("button", { name: /連結 GitHub/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "貼上 PAT" }));
    await user.type(within(dialog).getByLabelText("Personal access token"), SECRET);
    await user.click(within(dialog).getByRole("button", { name: "驗證並儲存" }));
    expect(await within(dialog).findByText("GitHub 拒絕了這個要求。")).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it("says what to do without a public address (GIT-031)", async () => {
    const c = core("owner", {
      [`POST ${G}/authorizations`]: apiError(503, "NOT_AVAILABLE"),
    });
    const user = userEvent.setup();
    renderAt("/settings/connections");
    await user.click(await screen.findByRole("button", { name: /連結 GitHub/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("contents: read")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "前往 GitHub" }));
    expect(await within(dialog).findByText(/沒有設定公開位址.*改貼 PAT/)).toBeInTheDocument();
    expect(c.callsTo(`POST ${G}/authorizations`)[0]!.body).toEqual({
      appId: "gha_1",
      mode: "authorize",
      name: "",
      connectionId: "",
    });
  });

  it("shows the callback and webhook checks apart, offering nothing that publishes the panel", async () => {
    core("owner", {
      [`GET ${G}/apps/gha_1/reachability`]: {
        status: 200,
        body: {
          reachability: {
            browserCallback: { status: "not-configured", requestHostMatches: false, message: "no public origin" },
            webhook: { status: "not-configured", message: "no webhook" },
            pollingAvailable: true,
          },
        },
      },
    });
    const user = userEvent.setup();
    renderAt("/settings/connections");
    await user.click(await screen.findByRole("button", { name: "可達性" }));
    const dialog = await screen.findByRole("dialog");
    const cb = await within(dialog).findByRole("region", { name: "瀏覽器回呼" });
    const wh = within(dialog).getByRole("region", { name: "Webhook 送達" });
    expect(within(cb).getByText("沒有公開位址")).toBeInTheDocument();
    expect(within(cb).getByText(/改用 PAT.*不會替你公開管理頁/)).toBeInTheDocument();
    expect(within(wh).getByText("沒有設定 Webhook")).toBeInTheDocument();
    expect(within(dialog).getByText(/定期檢查可用/)).toBeInTheDocument();
  });

  it("guides App creation asking only for reading unless more is chosen (GH-T13)", async () => {
    const c = core("owner", {
      [`POST ${G}/app-manifests`]: apiError(503, "NOT_AVAILABLE"),
    });
    const user = userEvent.setup();
    renderAt("/settings/connections");
    await user.click(await screen.findByRole("button", { name: "新增 App" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/都不選也能部署/)).toBeInTheDocument();
    expect(within(dialog).getByText(/推送後立刻部署/)).toBeInTheDocument();
    expect(within(dialog).getByText(/statuses: write/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "前往 GitHub 建立" }));
    await waitFor(() => expect(c.callsTo(`POST ${G}/app-manifests`)).toHaveLength(1));
    expect(c.callsTo(`POST ${G}/app-manifests`)[0]!.body).toEqual({
      name: "HazelminX",
      organization: "",
      capabilities: [],
      webhookUrl: "",
    });
  });

  it("keeps App management locked for someone without platform:write", async () => {
    core("project_admin");
    renderAt("/settings/connections");
    // The connection and the App of the same organisation both show "@hazelnut"; either may load first.
    expect((await screen.findAllByText("@hazelnut")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /新增 App/ })).toBeDisabled();
  });

  it("explains a role that cannot use GitHub", async () => {
    const c = core("viewer");
    renderAt("/settings/connections");
    expect(await screen.findByText("你的角色不能使用 GitHub 連線")).toBeInTheDocument();
    expect(c.callsTo(`GET ${G}/connections`)).toHaveLength(0);
  });
});

describe("GitHub 回呼", () => {
  const at = (search: string) => {
    window.history.replaceState(null, "", `/sources/github/callback${search}`);
    return renderAt(`/sources/github/callback${search}`);
  };

  it("finishes once, shows what GitHub reported and wipes the code from the address (GH-T01)", async () => {
    const c = core("owner", {
      [`POST ${G}/authorizations/complete`]: {
        status: 200,
        body: { result: { purpose: "install", connections: [org] } },
      },
    });
    at("?code=c0de&state=st4te&installation_id=77&setup_action=install");
    expect(await screen.findByText("已連結 1 份 GitHub 連線")).toBeInTheDocument();
    expect(screen.getByText("@hazelnut")).toBeInTheDocument();
    expect(screen.getByText("contents:read, metadata:read")).toBeInTheDocument();
    expect(c.callsTo(`POST ${G}/authorizations/complete`)).toHaveLength(1);
    expect(c.callsTo(`POST ${G}/authorizations/complete`)[0]!.body).toEqual({
      code: "c0de",
      state: "st4te",
      installationId: 77,
      setupAction: "install",
      error: "",
    });
    expect(window.location.search).toBe("");
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("names why a callback was refused and that nothing changed (GH-T14)", async () => {
    core("owner", {
      [`POST ${G}/authorizations/complete`]: apiError(400, "GITHUB_AUTHORIZATION_INVALID", {
        details: { reason: "session-mismatch" },
      }),
    });
    at("?code=c0de&state=st4te");
    expect(await screen.findByText("授權要在開始它的同一個瀏覽器完成。")).toBeInTheDocument();
    expect(screen.getByText("原有的連線都沒有改變。")).toBeInTheDocument();
  });

  it("tells Core when the user cancelled on GitHub", async () => {
    const c = core("owner", { [`POST ${G}/authorizations/cancel`]: { status: 204 } });
    at("?error=access_denied&state=st4te");
    expect(await screen.findByText("已在 GitHub 取消授權")).toBeInTheDocument();
    expect(c.callsTo(`POST ${G}/authorizations/cancel`)[0]!.body).toEqual({ state: "st4te" });
    expect(c.callsTo(`POST ${G}/authorizations/complete`)).toHaveLength(0);
  });

  it("does nothing without a state", async () => {
    const c = core();
    at("");
    expect(await screen.findByText("網址裡沒有授權資料")).toBeInTheDocument();
    expect(c.callsTo(`POST ${G}/authorizations/complete`)).toHaveLength(0);
  });
});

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
  pushedAt: "2026-11-28T12:00:00Z",
  sizeKb: 10,
  push: true,
  admin: false,
  connectionId: "ghc_1",
  connectionName: "hazelnut",
  connectionKind: "app-installation",
  connectionState: "active",
  seenAt: NOW,
  ...over,
});
const viaApp = repo({});
const viaPat = repo({ connectionId: "ghc_2", connectionName: "hazelnut-bot", connectionKind: "pat" });
const archived = repo({ id: 502, fullName: "hazelnut/old", archived: true, stale: true });
const SHA = "0123456789abcdef0123456789abcdef01234567";
const commit = { sha: SHA, message: "fix: logs\n\nbody", author: "tim", date: NOW };
const R = `${G}/connections/ghc_1/repositories/501`;
const sync = (id: string, over: Record<string, unknown>) => ({
  status: 200,
  body: { sync: { connectionId: id, state: "complete", complete: true, repositories: 3, sources: [], ...over } },
});

function pickerCore(over: Record<string, unknown> = {}) {
  return core("owner", {
    [`GET ${G}/connections`]: { status: 200, body: page([org, connection({ ...pat, accessExpiresAt: undefined })]) },
    [`GET ${G}/repositories`]: { status: 200, body: page([viaApp, viaPat, archived]) },
    [`GET ${G}/connections/ghc_1/repositories/sync`]: sync("ghc_1", {
      state: "partial",
      complete: false,
      repositories: 120,
      sources: [
        { key: "org:acme", kind: "org", login: "acme", state: "failed", repositories: 0, error: "SAML enforced" },
      ],
    }),
    [`GET ${G}/connections/ghc_2/repositories/sync`]: sync("ghc_2", {
      state: "rate-limited",
      complete: false,
      retryAt: "2026-11-29T12:30:00Z",
    }),
    [`GET ${R}/branches`]: {
      status: 200,
      body: {
        items: [
          { name: "main", sha: SHA },
          { name: "dev", sha: SHA },
        ],
        page: { limit: 100 },
      },
    },
    [`GET ${R}/resolve`]: { status: 200, body: { resolved: { ref: "main", defaultBranch: "main", commit } } },
    [`GET ${R}/compose-files`]: {
      status: 200,
      body: {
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
      },
    },
    ...over,
  });
}

async function openPicker() {
  const user = userEvent.setup();
  renderAt("/projects/new/github");
  await user.click(await screen.findByRole("button", { name: "挑選倉庫" }));
  return { user, dialog: await screen.findByRole("dialog") };
}

describe("挑選 GitHub 倉庫", () => {
  it("lists the same repository through each connection and keeps loaded apart from fully synced (GH-T05, GH-T06, GH-T07)", async () => {
    pickerCore();
    const { dialog } = await openPicker();
    const picks = await within(dialog).findAllByRole("button", { name: /hazelnut\/report/ });
    expect(picks.map((b) => b.getAttribute("aria-label"))).toEqual([
      "經 hazelnut 選 hazelnut/report",
      "經 hazelnut-bot 選 hazelnut/report",
    ]);
    expect(await within(dialog).findByText("部分完成")).toBeInTheDocument();
    expect(within(dialog).getByText("目前已載入 120 個")).toBeInTheDocument();
    expect(within(dialog).getByText("SAML enforced")).toBeInTheDocument();
    expect(within(dialog).getByText("被 GitHub 限流")).toBeInTheDocument();
    expect(within(dialog).queryByText("已完整同步")).toBeNull();
    expect(within(dialog).getByText("已封存")).toBeInTheDocument();
    expect(within(dialog).getByText("授權已變更")).toBeInTheDocument();
    expect(within(dialog).getAllByText("私人").length).toBeGreaterThan(0);
  });

  it("sends search and filters to Core and runs sync steps until it settles", async () => {
    let steps = 0;
    const c = pickerCore({
      [`POST ${G}/connections/ghc_1/repositories/sync`]: () => {
        steps++;
        return sync("ghc_1", steps < 3 ? { state: "syncing", complete: false } : { repositories: 130 });
      },
    });
    const { user, dialog } = await openPicker();
    await within(dialog).findAllByRole("button", { name: /hazelnut\/report/ });
    await user.type(within(dialog).getByLabelText("搜尋倉庫"), "rep");
    await user.click(within(dialog).getByRole("button", { name: "公開" }));
    await user.click(within(dialog).getByRole("button", { name: "包含封存" }));
    await waitFor(() => {
      const q = c.callsTo(`GET ${G}/repositories`).at(-1)!.query;
      expect(q.get("q")).toBe("rep");
      expect(q.get("visibility")).toBe("public");
      expect(q.has("archived")).toBe(false);
    });
    await user.click(within(dialog).getAllByRole("button", { name: "重新同步" })[0]!);
    expect(await within(dialog).findByText("已完整同步")).toBeInTheDocument();
    expect(steps).toBe(3);
  });

  it("pins the version to a commit and shows the Compose file order (GH-T08)", async () => {
    const c = pickerCore();
    const { user, dialog } = await openPicker();
    await user.click((await within(dialog).findAllByRole("button", { name: /hazelnut\/report/ }))[0]!);
    expect(await within(dialog).findByText("0123456")).toHaveAttribute("title", SHA);
    expect(within(dialog).getByText(/之後分支或標籤移動/)).toBeInTheDocument();
    expect(await within(dialog).findByText(/找到 2 個放 Compose 檔的目錄/)).toBeInTheDocument();
    const use = within(dialog).getByRole("button", { name: "用這個" });
    expect(use).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "/" }));
    expect(within(dialog).getByText("compose.override.yaml")).toBeInTheDocument();
    expect(within(dialog).getByText("docker-compose.yml")).toBeInTheDocument();
    expect(c.callsTo(`GET ${R}/compose-files`)[0]!.query.get("ref")).toBe(SHA);
    await user.click(use);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("hazelnut/report")).toBeInTheDocument();
    expect(screen.getByText("0123456")).toHaveAttribute("title", SHA);
    // Only the chosen connection was asked.
    expect(c.calls.some((x) => x.path.includes("/connections/ghc_2/repositories/501"))).toBe(false);
  });

  it("says why the chosen connection stopped working and does not switch to the other (GH-T07)", async () => {
    const c = pickerCore({
      [`GET ${R}/resolve`]: apiError(409, "GITHUB_REAUTHORIZATION_REQUIRED"),
    });
    const { user, dialog } = await openPicker();
    await user.click((await within(dialog).findAllByRole("button", { name: /hazelnut\/report/ }))[0]!);
    expect(await within(dialog).findByText(/這份連線需要重新授權，不會改用其他連線/)).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "到連線頁處理" })).toHaveAttribute("href", "/settings/connections");
    expect(c.calls.some((x) => x.path.includes("/connections/ghc_2/repositories/501"))).toBe(false);
  });

  it("explains an empty repository and one without Compose", async () => {
    pickerCore({ [`GET ${R}/branches`]: apiError(409, "GITHUB_REPOSITORY_EMPTY") });
    const first = await openPicker();
    await first.user.click((await within(first.dialog).findAllByRole("button", { name: /hazelnut\/report/ }))[0]!);
    expect(await within(first.dialog).findByText(/還沒有任何 commit/)).toBeInTheDocument();
  });

  it("explains a version without a Compose file", async () => {
    pickerCore({
      [`GET ${R}/compose-files`]: {
        status: 200,
        body: { compose: { ref: SHA, defaultBranch: "main", commit, state: "none", truncated: false, projects: [] } },
      },
    });
    const { user, dialog } = await openPicker();
    await user.click((await within(dialog).findAllByRole("button", { name: /hazelnut\/report/ }))[0]!);
    expect(await within(dialog).findByText(/這個版本找不到 Compose 檔/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "用這個" })).toBeDisabled();
  });

  it("offers ways out when nothing is found, keeping the draft", async () => {
    pickerCore({ [`GET ${G}/repositories`]: { status: 200, body: page([]) } });
    const { user, dialog } = await openPicker();
    expect(await within(dialog).findByText("還沒有載入任何倉庫")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "檢查授權" })).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "新增授權" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "改用網址手動輸入" }));
    await user.type(within(dialog).getByLabelText("倉庫網址"), "https://github.com/acme/site.git");
    await user.click(within(dialog).getByRole("button", { name: "用這個網址" }));
    expect(await screen.findByText("https://github.com/acme/site")).toBeInTheDocument();
  });
});
