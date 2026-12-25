import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../app/App";
import { routes } from "../app/routes";
import { initI18n } from "../i18n";
import { list, node, NOW } from "../nodes/fixtures";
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
});

const B = "/management/v1";
const ROLES = {
  roles: [
    { role: "owner", actions: ["*"] },
    { role: "project_admin", actions: ["projects:read", "projects:write", "projects:deploy", "nodes:read"] },
    { role: "viewer", actions: ["projects:read", "nodes:read"] },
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

const page = (items: unknown[]) => ({
  items,
  page: {
    limit: 200,
    queryCap: 10000,
    timeoutSeconds: 10,
    sort: "name",
    total: items.length,
    capped: false,
    timedOut: false,
  },
});
const project = {
  id: "prj_1",
  name: "shop",
  displayName: "",
  description: "",
  createdAt: NOW,
  createdBy: "u1",
  updatedAt: NOW,
  version: 1,
};
const prod = {
  id: "env_p",
  projectId: "prj_1",
  name: "production",
  description: "",
  createdAt: NOW,
  createdBy: "u1",
  updatedAt: NOW,
  version: 1,
};
const staging = { ...prod, id: "env_s", name: "staging" };
const E = `${B}/projects/prj_1/environments/env_p`;
const host = node({ id: "n1", name: "hazel-tw-01" });

const unit = {
  id: "unit_1",
  projectId: "prj_1",
  environmentId: "env_p",
  name: "app",
  composeProject: "shop-production-app",
  source: "editor",
  mainFile: "compose.yaml",
  extraFiles: [],
  profiles: [],
  workingDir: "",
  target: { nodeId: "n1", engineEnvironmentId: "env:/var/run/docker.sock" },
  files: [
    { path: "compose.yaml", content: "services: {}\n", secret: false, size: 13, sha256: "ab".repeat(32) },
    { path: ".env", secret: true, size: 20, sha256: "cd".repeat(32) },
  ],
  createdAt: NOW,
  createdBy: "u1",
  updatedAt: NOW,
  version: 3,
};
const analysis = {
  composeProject: "shop-production-app",
  valid: true,
  files: ["compose.yaml"],
  projectDir: ".",
  profiles: [],
  findings: [
    {
      severity: "warning",
      code: "image-latest",
      file: "compose.yaml",
      attribute: "services.web.image",
      message: "uses latest",
    },
    { severity: "high-risk", code: "privileged", attribute: "services.web.privileged", message: "runs privileged" },
  ],
  services: [],
  variables: [],
  networks: [],
  volumes: [],
  configs: [],
  secrets: [],
};
const preview = {
  analysis,
  blockers: [],
  deployable: true,
  needsApproval: true,
  hostChecksPending: ["images-reachable"],
  target: { state: "ready", nodeId: "n1", engineEnvironmentId: "env:/var/run/docker.sock", kind: "docker" },
};
const plan = (over: Record<string, unknown> = {}) => ({
  id: "pln_1",
  kind: "compose.deploy",
  state: "awaiting_approval",
  summary: "deploy shop-production-app on hazel-tw-01 · production",
  digest: "sha256:abc",
  risk: "high",
  executable: false,
  createdAt: NOW,
  updatedAt: NOW,
  expiresAt: NOW,
  requestedBy: { id: "u1", name: "tim" },
  approval: { action: "projects:deploy", required: true, ownerRequired: true, autoApproved: false },
  targets: [
    {
      key: "compose-unit:unit_1",
      kind: "compose-unit",
      id: "unit_1",
      name: "shop-production-app",
      node: "fp",
      nodeName: "hazel-tw-01",
      environment: "production",
      scope: { kind: "project", id: "prj_1" },
      version: 3,
    },
  ],
  checks: [{ id: "privileged:x", status: "high_risk", title: "privileged", detail: "runs privileged" }],
  changes: [],
  affected: [],
  params: {},
  ...over,
});

function core(role = "owner", over: Record<string, unknown> = {}) {
  return fakeCore({
    [`GET ${B}/auth/session`]: session(role),
    [`GET ${B}/roles`]: { status: 200, body: ROLES },
    [`GET ${B}/nodes`]: { status: 200, body: list([host]) },
    [`GET ${B}/projects`]: { status: 200, body: page([project]) },
    [`GET ${B}/projects/prj_1`]: { status: 200, body: { project } },
    [`GET ${B}/projects/prj_1/environments`]: { status: 200, body: page([prod, staging]) },
    [`GET ${E}/compose`]: { status: 200, body: { unit, analysis } },
    [`GET ${E}/compose/preview`]: { status: 200, body: { preview } },
    [`GET ${E}/compose/deployments`]: { status: 200, body: { deployments: [] } },
    [`GET ${B}/projects/prj_1/environments/env_s/compose`]: apiError(404, "NOT_FOUND"),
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

/** The four answers of a confirmation, by question (DESIGN.md 確認框的內容). */
function factsOf(dialog: HTMLElement): Record<string, string> {
  const out: Record<string, string> = {};
  dialog.querySelectorAll(".hx-facts dt").forEach((dt) => {
    out[dt.textContent ?? ""] = dt.nextElementSibling?.textContent ?? "";
  });
  return out;
}
const QUESTIONS = ["會改什麼", "會不會中斷", "不受影響", "反悔的話"];

describe("projects list", () => {
  it("lists projects with links to each environment", async () => {
    core();
    renderAt("/projects");
    const link = await screen.findByRole("link", { name: "production" });
    expect(link).toHaveAttribute("href", "/projects/prj_1/env_p");
    expect(screen.getByRole("link", { name: "shop" })).toHaveAttribute("href", "/projects/prj_1");
  });

  it("creates a project and opens it; a name Core would refuse cannot be sent", async () => {
    const c = core("owner", {
      [`POST ${B}/projects`]: { status: 201, body: { project } },
    });
    const router = renderAt("/projects");
    await userEvent.click(await screen.findByRole("button", { name: "新增專案" }));
    const dialog = await screen.findByRole("dialog", { name: "新增專案" });
    await userEvent.type(within(dialog).getByLabelText("專案名稱"), "Shop-");
    expect(within(dialog).getByRole("button", { name: "建立專案" })).toBeDisabled();
    await userEvent.clear(within(dialog).getByLabelText("專案名稱"));
    await userEvent.type(within(dialog).getByLabelText("專案名稱"), "shop");
    await userEvent.click(within(dialog).getByRole("button", { name: "建立專案" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/projects\/prj_1/));
    expect(c.callsTo(`POST ${B}/projects`)[0]!.body).toEqual({ name: "shop", displayName: "", description: "" });
  });

  it("locks 新增專案 for an account without projects:write", async () => {
    core("viewer");
    renderAt("/projects");
    await screen.findByRole("link", { name: "shop" });
    expect(screen.getAllByRole("button", { name: /新增專案/ })[0]).toBeDisabled();
  });
});

describe("projects list states (UI-007, UI-011)", () => {
  it("a list that cannot be read is a failure with a retry, never an empty list", async () => {
    const c = core("owner", { [`GET ${B}/projects`]: apiError(500, "INTERNAL", { traceId: "t-77" }) });
    renderAt("/projects");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("讀不到專案清單");
    expect(alert).toHaveTextContent("專案本身不受影響，還在主機上運作。");
    expect(alert).toHaveTextContent("代碼 INTERNAL · HTTP 500 · 追蹤碼 t-77");
    expect(screen.queryByText("還沒有專案")).toBeNull();
    c.on(`GET ${B}/projects`, { status: 200, body: page([project]) });
    await userEvent.click(within(alert).getByRole("button", { name: "再試一次" }));
    expect(await screen.findByRole("link", { name: "shop" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("when a refresh fails the rows stay, with the time they were read", async () => {
    const c = core();
    renderAt("/projects");
    await screen.findByRole("link", { name: "shop" });
    c.on(`GET ${B}/projects`, apiError(503, "PLATFORM_DEGRADED"));
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    expect(await screen.findByText(/更新失敗 · 畫面上是 \d\d:\d\d:\d\d 讀到的資料/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "shop" })).toBeInTheDocument();
  });

  it("a project whose environments cannot be read is named as missing, not shown as having none", async () => {
    core("owner", { [`GET ${B}/projects/prj_1/environments`]: apiError(500, "INTERNAL") });
    renderAt("/projects");
    expect(await screen.findByText("只顯示一部分 · 讀不到1 個專案的環境")).toBeInTheDocument();
    expect(screen.queryByText("還沒有環境")).toBeNull();
  });

  it("a failed create keeps what was typed and says whether anything changed", async () => {
    core("owner", { [`POST ${B}/projects`]: apiError(500, "INTERNAL") });
    renderAt("/projects");
    await userEvent.click(await screen.findByRole("button", { name: "新增專案" }));
    const dialog = await screen.findByRole("dialog", { name: "新增專案" });
    await userEvent.type(within(dialog).getByLabelText("專案名稱"), "shop-2");
    await userEvent.click(within(dialog).getByRole("button", { name: "建立專案" }));
    expect(await within(dialog).findByText(/不確定這次的操作有沒有生效/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("專案名稱")).toHaveValue("shop-2");
  });
});

describe("platform degradation (ROB-004, T-160)", () => {
  const PS = `GET ${B}/platform-state`;
  const state = (over: Record<string, unknown> = {}) => ({
    status: 200,
    body: { degraded: false, mode: "", writable: true, allowedJobKinds: [], ...over },
  });

  it("a healthy platform shows no bar and leaves the write buttons alone", async () => {
    core("owner", { [PS]: state() });
    renderAt("/projects");
    // Enabled once the permissions are known.
    await waitFor(() => expect(screen.getByRole("button", { name: "新增專案" })).toBeEnabled());
    expect(screen.queryByText("平台目前只能讀取")).toBeNull();
  });

  it("while the database is read-only the bar says so, and write buttons are disabled with that reason", async () => {
    const c = core("owner", { [PS]: state({ degraded: true, mode: "database-read-only", writable: false }) });
    renderAt("/projects");
    expect(await screen.findByText("平台目前只能讀取")).toBeInTheDocument();
    expect(screen.getByText(/所有變更暫時停用/)).toBeInTheDocument();
    const add = await screen.findByRole("button", { name: /新增專案/ });
    expect(add).toBeDisabled();
    expect(add).toHaveTextContent("平台目前只能讀取，資料庫恢復前不能變更");
    // Reading goes on: the list is there.
    expect(await screen.findByRole("link", { name: "shop" })).toBeInTheDocument();
    expect(c.callsTo(`POST ${B}/projects`)).toHaveLength(0);
  });

  it("the reason is the platform's even for someone who also lacks the permission", async () => {
    core("auditor", { [PS]: state({ degraded: true, mode: "database-read-only", writable: false }) });
    renderAt("/projects");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /新增專案/ })).toHaveTextContent(
        "平台目前只能讀取，資料庫恢復前不能變更",
      ),
    );
    expect(screen.getByRole("button", { name: /新增專案/ })).not.toHaveTextContent("權限");
  });

  it("another degraded mode shows the bar with its mode and keeps changes enabled", async () => {
    core("owner", { [PS]: state({ degraded: true, mode: "data-disk-low", allowedJobKinds: ["platform.cleanup"] }) });
    renderAt("/projects");
    expect(await screen.findByText("平台降級中")).toBeInTheDocument();
    expect(screen.getByText(/模式：data-disk-low/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "新增專案" })).toBeEnabled());
  });

  it("superseded by another server: the bar says what happened and what to do, and other changes stay enabled", async () => {
    core("owner", { [PS]: state({ degraded: true, mode: "control-superseded" }) });
    renderAt("/projects");
    expect(await screen.findByText("另一台 HazelminX 伺服器接管了主機")).toBeInTheDocument();
    expect(screen.getByText(/--take-over-control/)).toBeInTheDocument();
    expect(screen.queryByText(/模式：/)).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "新增專案" })).toBeEnabled());
  });

  it("when the state cannot be read nothing is claimed: no bar, buttons as the permissions say", async () => {
    core("owner", { [PS]: apiError(500, "INTERNAL") });
    renderAt("/projects");
    await waitFor(() => expect(screen.getByRole("button", { name: "新增專案" })).toBeEnabled());
    expect(screen.queryByText("平台目前只能讀取")).toBeNull();
  });
});

describe("purpose levels (ROB-005)", () => {
  const planWith = (purpose?: string) => {
    const base = plan();
    return { ...base, targets: [{ ...base.targets[0]!, ...(purpose ? { purpose } : {}) }] };
  };

  it("an unlabelled environment says so, shows no badge, and no level row in the deployment preview", async () => {
    core();
    renderAt("/projects/prj_1/env_p/deploys");
    await screen.findByRole("region", { name: /^部署預檢/ });
    expect(screen.queryByText("有效等級")).toBeNull();
    expect(document.querySelector(".hx-purpose")).toBeNull();
  });

  it("the preview shows the effective level and where it comes from (T-161)", async () => {
    core("owner", {
      [`GET ${B}/projects/prj_1/environments`]: { status: 200, body: page([{ ...prod, purpose: "test" }, staging]) },
      [`GET ${E}/compose/preview`]: {
        status: 200,
        body: {
          preview: { ...preview, purpose: { effective: "production", environment: "test", node: "production" } },
        },
      },
    });
    renderAt("/projects/prj_1/env_p/deploys");
    const region = await screen.findByRole("region", { name: /^部署預檢/ });
    const row = (await within(region).findByText("有效等級")).closest("div")!;
    expect(within(row).getByText("正式")).toBeInTheDocument();
    expect(row).toHaveTextContent("環境 測試 · 主機 正式");
  });

  it("an account that may not see the host gets the effective level without the host's own label", async () => {
    core("owner", {
      [`GET ${E}/compose/preview`]: {
        status: 200,
        body: { preview: { ...preview, purpose: { effective: "production", environment: "" } } },
      },
    });
    renderAt("/projects/prj_1/env_p/deploys");
    const region = await screen.findByRole("region", { name: /^部署預檢/ });
    const row = (await within(region).findByText("有效等級")).closest("div")!;
    expect(row).toHaveTextContent("環境 未標示");
    expect(row).not.toHaveTextContent("主機");
  });

  it("approving a production target names the level, the environment and the host", async () => {
    core("owner", { [`GET ${B}/change-plans/pln_1`]: { status: 200, body: { plan: planWith("production") } } });
    renderAt("/projects/prj_1/env_p?plan=pln_1");
    const panel = await screen.findByRole("region", { name: /^部署計畫/ });
    await userEvent.click(await within(panel).findByRole("button", { name: "批准" }));
    const dialog = await screen.findByRole("dialog", { name: /批准部署/ });
    expect(within(dialog).getByText("這是正式等級：環境 production，主機 hazel-tw-01。")).toBeInTheDocument();
  });

  it.each([undefined, "test", "experimental"])(
    "approving a target of level %s adds no production wording",
    async (level) => {
      core("owner", { [`GET ${B}/change-plans/pln_1`]: { status: 200, body: { plan: planWith(level) } } });
      renderAt("/projects/prj_1/env_p?plan=pln_1");
      const panel = await screen.findByRole("region", { name: /^部署計畫/ });
      await userEvent.click(await within(panel).findByRole("button", { name: "批准" }));
      const dialog = await screen.findByRole("dialog", { name: /批准部署/ });
      expect(within(dialog).queryByText(/這是正式等級/)).toBeNull();
    },
  );

  it("the environment's level is set from its page, with the version it was read at", async () => {
    const c = core("owner", {
      [`PATCH ${E}`]: { status: 200, body: { environment: { ...prod, purpose: "production", version: 2 } } },
    });
    renderAt("/projects/prj_1/env_p");
    const row = (await screen.findByText("用途等級")).closest("div")!;
    expect(row).toHaveTextContent("未標示");
    await userEvent.click(within(row).getByRole("button", { name: "標示用途" }));
    const dialog = await screen.findByRole("dialog", { name: "production 的用途等級" });
    expect(within(dialog).getByRole("button", { name: "儲存" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("combobox", { name: "用途等級" }));
    await userEvent.click(await screen.findByRole("option", { name: "正式" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(c.callsTo(`PATCH ${E}`)).toHaveLength(1));
    expect(c.callsTo(`PATCH ${E}`)[0]!.body).toEqual({ purpose: "production" });
  });

  it("a new environment can be created with a level", async () => {
    const c = core("owner", {
      [`POST ${B}/projects/prj_1/environments`]: {
        status: 201,
        body: { environment: { ...prod, id: "env_n", name: "lab" } },
      },
    });
    renderAt("/projects/prj_1/env_p");
    await userEvent.click(await screen.findByRole("button", { name: "環境" }));
    const dialog = await screen.findByRole("dialog", { name: "新增 shop 的環境" });
    await userEvent.type(within(dialog).getByLabelText("環境名稱"), "lab");
    await userEvent.click(within(dialog).getByRole("combobox", { name: "用途等級" }));
    await userEvent.click(await screen.findByRole("option", { name: "實驗" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "建立環境" }));
    await waitFor(() => expect(c.callsTo(`POST ${B}/projects/prj_1/environments`)).toHaveLength(1));
    expect(c.callsTo(`POST ${B}/projects/prj_1/environments`)[0]!.body).toEqual({
      name: "lab",
      description: "",
      purpose: "experimental",
    });
  });
});

describe("project page", () => {
  it("opens the first environment, frames the environments as tabs, and shows the unit", async () => {
    core();
    const router = renderAt("/projects/prj_1");
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_p"));
    const tabs = await screen.findByRole("navigation", { name: "環境" });
    expect(within(tabs).getByRole("link", { name: "production" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText("shop-production-app")).toBeInTheDocument();
    // Findings: the high-risk one first, then the warning.
    const findings = screen.getByRole("region", { name: "Compose 檢查" });
    const rows = within(findings).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("高風險");
    expect(rows[1]).toHaveTextContent("警告");
    // Core's codes read in the interface language, Core's text underneath; an unknown code keeps Core's text.
    expect(rows[0]).toHaveTextContent("以特權模式執行，容器擁有所有權限與主機的所有裝置");
    expect(rows[0]).toHaveTextContent("privileged · runs privileged");
    expect(rows[1]).toHaveTextContent("uses latest");
    // A secret file is listed without content.
    expect(screen.getByRole("region", { name: /^檔案/ })).toHaveTextContent(".env機密");
  });

  it("an environment without a unit opens the editor; no host means no target sent", async () => {
    const c = core("owner", {
      [`POST ${B}/projects/prj_1/environments/env_s/compose/check`]: {
        status: 200,
        body: { analysis: { ...analysis, findings: [] } },
      },
    });
    renderAt("/projects/prj_1/env_s");
    expect(await screen.findByRole("heading", { name: "匯入 Compose" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "匯入" })).toBeDisabled();
    expect(screen.getByText("至少要有一個檔案")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "新增檔案" }));
    await userEvent.type(screen.getByLabelText("compose.yaml 的內容"), "services: {{}}");
    await userEvent.click(screen.getByRole("button", { name: "檢查" }));
    await waitFor(() => expect(c.callsTo(`POST ${B}/projects/prj_1/environments/env_s/compose/check`)).toHaveLength(1));
    const body = c.callsTo(`POST ${B}/projects/prj_1/environments/env_s/compose/check`)[0]!.body as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({ name: "app", mainFile: "compose.yaml", target: null, source: "editor" });
    expect(await screen.findByText("沒有要處理的項目")).toBeInTheDocument();
  });

  it("editing keeps a stored secret file unchanged and replaces with If-Match of the unit's version", async () => {
    const c = core("owner", {
      [`PUT ${E}/compose`]: { status: 200, body: { unit: { ...unit, version: 4 }, analysis } },
    });
    renderAt("/projects/prj_1/env_p/compose");
    expect(await screen.findByRole("heading", { name: "編輯 Compose" })).toBeInTheDocument();
    expect(screen.getByText(/已存的機密檔案/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "儲存" }));
    await waitFor(() => expect(c.callsTo(`PUT ${E}/compose`)).toHaveLength(1));
    const files = (c.callsTo(`PUT ${E}/compose`)[0]!.body as { files: unknown[] }).files;
    expect(files).toEqual([
      { path: "compose.yaml", content: "services: {}\n", secret: false },
      { path: ".env", secret: true, unchanged: true },
    ]);
    const init = vi.mocked(fetch).mock.calls.find((x) => (x[1] as RequestInit)?.method === "PUT")![1] as RequestInit;
    expect(new Headers(init.headers).get("If-Match")).toBe('"v3"');
  });
});

describe("editing while someone else saves (T-030)", () => {
  it("a stale save is not sent over theirs: the conflict offers to drop the edit or load the current version", async () => {
    let saved = { ...unit };
    const c = core("owner", {
      [`GET ${E}/compose`]: () => ({ status: 200, body: { unit: saved, analysis } }),
      [`PUT ${E}/compose`]: () => {
        // Someone else saved version 4 while this editor was open on version 3.
        saved = { ...unit, version: 4, workingDir: "theirs" };
        return apiError(412, "VERSION_MISMATCH", { details: { currentVersion: 4, currentETag: '"v4"' } });
      },
    });
    const router = renderAt("/projects/prj_1/env_p/compose");
    await screen.findByRole("heading", { name: "編輯 Compose" });
    await userEvent.click(await screen.findByRole("button", { name: "儲存" }));
    // The editor has other notices of its own; this is the conflict's.
    const conflict = (await screen.findByText("別人在你讀取之後改過這份資料")).closest<HTMLElement>('[role="alert"]')!;
    expect(conflict).toHaveTextContent("目前存的是第 4 版");
    // Loading the current version reads the unit again and edits that one: the next save carries version 4.
    c.on(`PUT ${E}/compose`, { status: 200, body: { unit: { ...unit, version: 5 }, analysis } });
    await userEvent.click(within(conflict).getByRole("button", { name: "載入目前版本再改" }));
    await waitFor(() => expect(screen.queryByText("別人在你讀取之後改過這份資料")).toBeNull());
    await userEvent.click(await screen.findByRole("button", { name: "儲存" }));
    await waitFor(() => expect(c.callsTo(`PUT ${E}/compose`)).toHaveLength(2));
    const puts = vi.mocked(fetch).mock.calls.filter((x) => (x[1] as RequestInit)?.method === "PUT");
    expect(new Headers((puts[0]![1] as RequestInit).headers).get("If-Match")).toBe('"v3"');
    expect(new Headers((puts[1]![1] as RequestInit).headers).get("If-Match")).toBe('"v4"');
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_p"));
  });

  it("dropping the edit leaves the editor without saving", async () => {
    const c = core("owner", {
      [`PUT ${E}/compose`]: apiError(412, "VERSION_MISMATCH", { details: { currentVersion: 4 } }),
    });
    const router = renderAt("/projects/prj_1/env_p/compose");
    await screen.findByRole("heading", { name: "編輯 Compose" });
    await userEvent.click(await screen.findByRole("button", { name: "儲存" }));
    await userEvent.click(await screen.findByRole("button", { name: "放棄修改" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_p"));
    expect(c.callsTo(`PUT ${E}/compose`)).toHaveLength(1);
  });
});

describe("deploying", () => {
  it("a plan that needs the owner shows a locked 批准 to anyone else", async () => {
    core("project_admin", { [`GET ${B}/change-plans/pln_1`]: { status: 200, body: { plan: plan() } } });
    renderAt("/projects/prj_1/env_p?plan=pln_1");
    const panel = await screen.findByRole("region", { name: /^部署計畫/ });
    expect(await within(panel).findByText("等待批准")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /批准/ })).toBeDisabled();
    expect(within(panel).getByText("含高風險設定，只有擁有者能批准")).toBeInTheDocument();
  });

  it("approval asks for the environment name, then runs the plan with its digest", async () => {
    let state = plan();
    const c = core("owner", {
      [`GET ${B}/change-plans/pln_1`]: () => ({ status: 200, body: { plan: state } }),
      [`POST ${B}/change-plans/pln_1/approve`]: () => {
        state = plan({
          state: "approved",
          executable: true,
          approval: { ...plan().approval, approvedBy: { id: "u1", name: "tim" } },
        });
        return { status: 200, body: { plan: state } };
      },
      [`POST ${B}/change-plans/pln_1/execute`]: () => {
        state = plan({
          state: "executed",
          execution: { at: NOW, by: { id: "u1", name: "tim" }, jobId: "job_1", requestId: "r" },
        });
        return { status: 202, body: { jobId: "job_1", deduplicated: false } };
      },
      [`GET ${B}/jobs/job_1`]: {
        status: 200,
        body: {
          job: {
            id: "job_1",
            state: "failed",
            progress: 50,
            steps: [
              { index: 0, name: "check the host", status: "done" },
              {
                index: 1,
                name: "run docker compose up",
                status: "failed",
                error: { code: "EXECUTOR_ACTION_FAILED", summary: "up exited 17" },
              },
            ],
          },
        },
      },
    });
    renderAt("/projects/prj_1/env_p?plan=pln_1");
    const panel = await screen.findByRole("region", { name: /^部署計畫/ });
    await userEvent.click(await within(panel).findByRole("button", { name: "批准" }));
    const dialog = await screen.findByRole("dialog", { name: /批准部署 shop-production-app 到 hazel-tw-01/ });
    const submit = within(dialog).getByRole("button", { name: "批准 production" });
    // A deployment can be brought back, so no name has to be typed.
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    const facts = factsOf(dialog);
    expect(Object.keys(facts)).toEqual(QUESTIONS);
    for (const q of QUESTIONS) expect(facts[q], q).not.toBe("");
    expect(within(dialog).getByText("看細節").closest("details")).not.toHaveAttribute("open");
    expect(within(dialog).getByText("runs privileged")).toBeInTheDocument();
    await userEvent.click(submit);
    await waitFor(() =>
      expect(c.callsTo(`POST ${B}/change-plans/pln_1/approve`)[0]!.body).toEqual({ digest: "sha256:abc" }),
    );
    await userEvent.click(await within(panel).findByRole("button", { name: "部署到 hazel-tw-01" }));
    await waitFor(() => expect(c.callsTo(`POST ${B}/change-plans/pln_1/execute`)).toHaveLength(1));
    expect(c.callsTo(`POST ${B}/change-plans/pln_1/execute`)[0]!.body).toMatchObject({ digest: "sha256:abc" });
    const job = await screen.findByRole("region", { name: /^部署進度/ });
    expect(await within(job).findByText(/沒能回到上一個健康的版本/)).toBeInTheDocument();
  });

  it("a retried run keeps its request id, and a conflict reads the plan again instead of failing", async () => {
    let calls = 0;
    const c = core("owner", {
      [`GET ${B}/change-plans/pln_1`]: () => ({
        status: 200,
        body: { plan: plan({ state: "approved", executable: true }) },
      }),
      [`POST ${B}/change-plans/pln_1/execute`]: () =>
        ++calls === 1 ? apiError(503, "PLATFORM_DEGRADED") : apiError(409, "REQUEST_ID_CONFLICT"),
    });
    renderAt("/projects/prj_1/env_p?plan=pln_1");
    const panel = await screen.findByRole("region", { name: /^部署計畫/ });
    const run = await within(panel).findByRole("button", { name: "部署到 hazel-tw-01" });
    await userEvent.click(run);
    await waitFor(() => expect(c.callsTo(`POST ${B}/change-plans/pln_1/execute`)).toHaveLength(1));
    await userEvent.click(await within(panel).findByRole("button", { name: "部署到 hazel-tw-01" }));
    await waitFor(() => expect(c.callsTo(`POST ${B}/change-plans/pln_1/execute`)).toHaveLength(2));
    const ids = c
      .callsTo(`POST ${B}/change-plans/pln_1/execute`)
      .map((x) => (x.body as { requestId: string }).requestId);
    expect(ids[0]).toBe(ids[1]);
    await waitFor(() => expect(c.callsTo(`GET ${B}/change-plans/pln_1`).length).toBeGreaterThan(1));
    expect(within(panel).queryByText(/REQUEST_ID_CONFLICT/)).toBeNull();
  });

  it("a host check that changed nothing does not warn about a partial update", async () => {
    core("owner", {
      [`GET ${B}/jobs/job_c`]: {
        status: 200,
        body: {
          job: {
            id: "job_c",
            state: "failed",
            progress: 0,
            steps: [
              {
                index: 0,
                name: "check the host",
                status: "failed",
                error: { code: "HOST_CHECK_FAILED", summary: "1 failed", nothingChanged: true },
              },
            ],
          },
        },
      },
    });
    renderAt("/projects/prj_1/env_p?check=job_c");
    const job = await screen.findByRole("region", { name: /^主機預檢/ });
    expect(await within(job).findByText("主機沒有任何變更。")).toBeInTheDocument();
    expect(within(job).queryByText(/沒能回到上一個健康的版本/)).toBeNull();
  });

  it("a failed deployment row says it was not rolled back", async () => {
    core("owner", {
      [`GET ${E}/compose/deployments`]: {
        status: 200,
        body: {
          deployments: [
            {
              id: "dep_1",
              unitId: "unit_1",
              unitVersion: 3,
              composeProject: "shop-production-app",
              revision: "job_1",
              manifestDigest: "x",
              nodeId: "n1",
              engineEnvironmentId: "env:/var/run/docker.sock",
              jobId: "job_1",
              state: "failed",
              errorCode: "EXECUTOR_ACTION_FAILED",
              errorMessage: "up exited 17",
              result: null,
              createdBy: "u1",
              startedAt: NOW,
              finishedAt: NOW,
            },
            {
              id: "dep_0",
              unitId: "unit_1",
              unitVersion: 2,
              composeProject: "shop-production-app",
              revision: "job_0",
              manifestDigest: "x",
              nodeId: "n1",
              engineEnvironmentId: "env:/var/run/docker.sock",
              jobId: "job_0",
              state: "succeeded",
              result: { containers: [{ name: "shop-web-1", state: "running" }] },
              createdBy: "u1",
              startedAt: NOW,
              finishedAt: NOW,
            },
          ],
        },
      },
    });
    renderAt("/projects/prj_1/env_p/deploys");
    const panel = await screen.findByRole("region", { name: /^部署紀錄/ });
    const rows = (await within(panel).findAllByRole("row")).slice(1);
    expect(rows[0]).toHaveTextContent("失敗");
    expect(rows[0]).toHaveTextContent("沒回到上一版，可能只更新一部分");
    expect(rows[1]).toHaveTextContent("shop-web-1 · running");
    expect(rows[1]).toHaveTextContent("hazel-tw-01");
  });

  it("a deployment job that rolled back says so instead of warning about a partial update", async () => {
    core("owner", {
      [`GET ${B}/change-plans/pln_1`]: {
        status: 200,
        body: {
          plan: plan({
            state: "executed",
            execution: { at: NOW, by: { id: "u1", name: "tim" }, jobId: "job_r", requestId: "r" },
          }),
        },
      },
      [`GET ${B}/jobs/job_r`]: {
        status: 200,
        body: {
          job: {
            id: "job_r",
            state: "rolled_back",
            progress: 100,
            steps: [{ index: 0, name: "deploy", status: "rolled_back" }],
          },
        },
      },
    });
    renderAt("/projects/prj_1/env_p?plan=pln_1");
    const job = await screen.findByRole("region", { name: /^部署進度/ });
    expect(await within(job).findByText("部署失敗，已自動回到上一個健康的版本。")).toBeInTheDocument();
    expect(within(job).queryByText(/沒能回到上一個健康的版本/)).toBeNull();
  });

  it("a rolled-back deployment row names the version it went back to", async () => {
    core("owner", {
      [`GET ${E}/compose/deployments`]: {
        status: 200,
        body: {
          deployments: [
            {
              id: "dep_1",
              unitId: "unit_1",
              unitVersion: 3,
              composeProject: "shop-production-app",
              revision: "job_1",
              manifestDigest: "x",
              nodeId: "n1",
              engineEnvironmentId: "env:/var/run/docker.sock",
              jobId: "job_1",
              state: "failed",
              errorCode: "EXECUTOR_ACTION_FAILED",
              errorMessage: "unhealthy",
              rolledBackTo: "dep_0",
              result: null,
              createdBy: "u1",
              startedAt: NOW,
              finishedAt: NOW,
            },
            {
              id: "dep_0",
              unitId: "unit_1",
              unitVersion: 2,
              composeProject: "shop-production-app",
              revision: "job_0",
              manifestDigest: "x",
              nodeId: "n1",
              engineEnvironmentId: "env:/var/run/docker.sock",
              jobId: "job_0",
              state: "succeeded",
              result: null,
              createdBy: "u1",
              startedAt: NOW,
              finishedAt: NOW,
            },
          ],
        },
      },
    });
    renderAt("/projects/prj_1/env_p/deploys");
    const panel = await screen.findByRole("region", { name: /^部署紀錄/ });
    const rows = (await within(panel).findAllByRole("row")).slice(1);
    expect(rows[0]).toHaveTextContent("已回到 job_0");
    expect(rows[0]).not.toHaveTextContent("沒回到上一版");
  });
});

describe("managing a project and its environments (ticket 044.4)", () => {
  const ifMatchOf = (method: string) => {
    const init = vi.mocked(fetch).mock.calls.find((x) => (x[1] as RequestInit)?.method === method)![1] as RequestInit;
    return new Headers(init.headers).get("If-Match");
  };
  const openMenu = async (name: string, item: string) => {
    await userEvent.click(await screen.findByRole("button", { name }));
    await userEvent.click(await screen.findByRole("menuitem", { name: item }));
  };

  it("renames and describes a project, sending only what changed with the version it was read at", async () => {
    const c = core("owner", {
      [`PATCH ${B}/projects/prj_1`]: { status: 200, body: { project: { ...project, version: 2 } } },
    });
    renderAt("/projects/prj_1/env_p");
    await openMenu("shop 的更多操作", "改名與說明");
    const dialog = await screen.findByRole("dialog", { name: "修改專案 shop" });
    expect(within(dialog).getByRole("button", { name: "儲存" })).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText("說明（選填）"), "the shop");
    await userEvent.click(within(dialog).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(c.callsTo(`PATCH ${B}/projects/prj_1`)).toHaveLength(1));
    expect(c.callsTo(`PATCH ${B}/projects/prj_1`)[0]!.body).toEqual({ description: "the shop" });
    expect(ifMatchOf("PATCH")).toBe('"v1"');
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a new name Core would refuse cannot be sent; a rename says the deployed Compose name stays", async () => {
    const c = core();
    renderAt("/projects/prj_1/env_p");
    await openMenu("shop 的更多操作", "改名與說明");
    const dialog = await screen.findByRole("dialog", { name: "修改專案 shop" });
    const name = within(dialog).getByLabelText("專案名稱");
    await userEvent.clear(name);
    await userEvent.type(name, "Shop_2");
    expect(within(dialog).getByRole("button", { name: "儲存" })).toBeDisabled();
    await userEvent.clear(name);
    await userEvent.type(name, "shop-2");
    expect(within(dialog).getByText(/改名不會改到已經部署的 Compose 專案名稱/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "儲存" })).toBeEnabled();
    expect(c.callsTo(`PATCH ${B}/projects/prj_1`)).toHaveLength(0);
  });

  it("a project that was changed meanwhile is not overwritten: the conflict is shown", async () => {
    core("owner", {
      [`PATCH ${B}/projects/prj_1`]: apiError(412, "VERSION_MISMATCH", { details: { currentVersion: 2 } }),
    });
    renderAt("/projects/prj_1/env_p");
    await openMenu("shop 的更多操作", "改名與說明");
    const dialog = await screen.findByRole("dialog", { name: "修改專案 shop" });
    await userEvent.type(within(dialog).getByLabelText("說明（選填）"), "mine");
    await userEvent.click(within(dialog).getByRole("button", { name: "儲存" }));
    expect(await within(dialog).findByText("別人在你讀取之後改過這份資料")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("說明（選填）")).toHaveValue("mine");
  });

  it("a project with environments cannot be deleted, and says which thing to remove first", async () => {
    const c = core();
    renderAt("/projects/prj_1/env_p");
    await openMenu("shop 的更多操作", "刪除專案");
    const dialog = await screen.findByRole("dialog", { name: "刪除專案 shop？" });
    expect(within(dialog).getByText("這個專案還有 2 個環境，先刪除它們才能刪專案。")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "刪除" })).toBeDisabled();
    expect(c.callsTo(`DELETE ${B}/projects/prj_1`)).toHaveLength(0);
  });

  it("an empty project is deleted after its four answers, with If-Match, then the list opens", async () => {
    const c = core("owner", {
      [`GET ${B}/projects/prj_1/environments`]: { status: 200, body: page([]) },
      [`DELETE ${B}/projects/prj_1`]: { status: 204 },
    });
    const router = renderAt("/projects/prj_1");
    await openMenu("shop 的更多操作", "刪除專案");
    const dialog = await screen.findByRole("dialog", { name: "刪除專案 shop？" });
    const del = within(dialog).getByRole("button", { name: "刪除" });
    expect(Object.keys(factsOf(dialog))).toEqual(QUESTIONS);
    expect(c.callsTo(`DELETE ${B}/projects/prj_1`)).toHaveLength(0);
    await userEvent.click(del);
    await waitFor(() => expect(c.callsTo(`DELETE ${B}/projects/prj_1`)).toHaveLength(1));
    expect(ifMatchOf("DELETE")).toBe('"v1"');
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
  });

  it("after a delete the list is read again, not drawn from the copy that still has the project", async () => {
    let deleted = false;
    const c = core("owner", {
      [`GET ${B}/projects/prj_1/environments`]: { status: 200, body: page([]) },
    });
    c.on(`GET ${B}/projects`, () => ({ status: 200, body: page(deleted ? [] : [project]) }));
    c.on(`DELETE ${B}/projects/prj_1`, () => {
      deleted = true;
      return { status: 204 };
    });
    // Through the list first, so a copy of it with the project is in the cache.
    const router = renderAt("/projects");
    await userEvent.click(await screen.findByRole("link", { name: "shop" }));
    await openMenu("shop 的更多操作", "刪除專案");
    const dialog = await screen.findByRole("dialog", { name: "刪除專案 shop？" });
    const before = c.callsTo(`GET ${B}/projects/prj_1/environments`).length;
    await userEvent.click(within(dialog).getByRole("button", { name: "刪除" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects"));
    await waitFor(() => expect(screen.queryByRole("link", { name: "shop" })).toBeNull());
    // Core is not asked about the environments of a project that is gone (it would answer 404).
    expect(c.callsTo(`GET ${B}/projects/prj_1/environments`)).toHaveLength(before);
  });

  it("when Core still refuses the delete, its reason is written and nothing is claimed deleted", async () => {
    core("owner", {
      [`GET ${B}/projects/prj_1/environments`]: { status: 200, body: page([]) },
      [`DELETE ${B}/projects/prj_1`]: apiError(409, "RESOURCE_REFERENCED"),
    });
    const router = renderAt("/projects/prj_1");
    await openMenu("shop 的更多操作", "刪除專案");
    const dialog = await screen.findByRole("dialog", { name: "刪除專案 shop？" });
    await userEvent.click(within(dialog).getByRole("button", { name: "刪除" }));
    expect(await within(dialog).findByText("沒有刪除：這個專案還有環境，先刪除環境。")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/projects/prj_1");
  });

  it("renames an environment with the version it was read at", async () => {
    const c = core("owner", {
      [`PATCH ${E}`]: { status: 200, body: { environment: { ...prod, name: "live", version: 2 } } },
    });
    renderAt("/projects/prj_1/env_p");
    await openMenu("環境 production 的更多操作", "改名與說明");
    const dialog = await screen.findByRole("dialog", { name: "修改環境 production" });
    const name = within(dialog).getByLabelText("環境名稱");
    await userEvent.clear(name);
    await userEvent.type(name, "live");
    await userEvent.click(within(dialog).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(c.callsTo(`PATCH ${E}`)).toHaveLength(1));
    expect(c.callsTo(`PATCH ${E}`)[0]!.body).toEqual({ name: "live" });
    expect(ifMatchOf("PATCH")).toBe('"v1"');
  });

  it("an environment that still has a Compose unit cannot be deleted until the unit is removed", async () => {
    const c = core();
    renderAt("/projects/prj_1/env_p");
    await openMenu("環境 production 的更多操作", "刪除環境");
    const dialog = await screen.findByRole("dialog", { name: "刪除環境 production？" });
    expect(within(dialog).getByText("這個環境還有 Compose，先移除 Compose 才能刪環境。")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "刪除" })).toBeDisabled();
    expect(c.callsTo(`DELETE ${E}`)).toHaveLength(0);
  });

  it("an environment without a unit is deleted; it offers no Compose to remove", async () => {
    const S = `${B}/projects/prj_1/environments/env_s`;
    let left = [prod, staging];
    const c = core("owner", {
      [`GET ${B}/projects/prj_1/environments`]: () => ({ status: 200, body: page(left) }),
      [`DELETE ${S}`]: () => {
        left = [prod];
        return { status: 204 };
      },
    });
    const router = renderAt("/projects/prj_1/env_s");
    await userEvent.click(await screen.findByRole("button", { name: "環境 staging 的更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "刪除環境" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "移除 Compose" })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "刪除環境" }));
    const dialog = await screen.findByRole("dialog", { name: "刪除環境 staging？" });
    await userEvent.click(within(dialog).getByRole("button", { name: "刪除" }));
    await waitFor(() => expect(c.callsTo(`DELETE ${S}`)).toHaveLength(1));
    expect(ifMatchOf("DELETE")).toBe('"v1"');
    // The project page opens its first environment: the deleted one is gone from the tabs.
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_p"));
    expect(screen.queryByRole("link", { name: /staging/ })).toBeNull();
  });

  it("removing the Compose unit says the host's containers are left alone, and sends the unit's version", async () => {
    const c = core("owner", { [`DELETE ${E}/compose`]: { status: 204 } });
    renderAt("/projects/prj_1/env_p");
    await openMenu("環境 production 的更多操作", "移除 Compose");
    const dialog = await screen.findByRole("dialog", { name: "移除 Compose shop-production-app？" });
    expect(within(dialog).getByText(/主機上的容器、映像與資料不會被動到/)).toBeInTheDocument();
    expect(c.callsTo(`DELETE ${E}/compose`)).toHaveLength(0);
    c.on(`GET ${E}/compose`, apiError(404, "NOT_FOUND"));
    // Files, secrets and records are gone for good: the name is typed, and the files are one click away.
    expect(Object.keys(factsOf(dialog))).toEqual(QUESTIONS);
    const rm = within(dialog).getByRole("button", { name: "移除" });
    expect(rm).toBeDisabled();
    expect(within(dialog).getByRole("link", { name: "先看 Compose 檔案" })).toHaveAttribute(
      "href",
      "/projects/prj_1/env_p/compose",
    );
    const field = within(dialog).getByLabelText("輸入 shop-production-app 確認");
    await userEvent.type(field, "shop-production-ap{Enter}");
    expect(rm).toBeDisabled();
    expect(c.callsTo(`DELETE ${E}/compose`)).toHaveLength(0);
    await userEvent.type(field, "p");
    await userEvent.click(rm);
    await waitFor(() => expect(c.callsTo(`DELETE ${E}/compose`)).toHaveLength(1));
    expect(ifMatchOf("DELETE")).toBe('"v3"');
    expect(await screen.findByRole("heading", { name: "匯入 Compose" })).toBeInTheDocument();
  });

  it("a Compose unit whose deployment is unfinished is kept, and the job is one click away", async () => {
    core("owner", {
      [`DELETE ${E}/compose`]: {
        status: 409,
        body: { code: "RESOURCE_REFERENCED", message: "it still has unfinished jobs", details: { ids: ["job_7"] } },
      },
    });
    renderAt("/projects/prj_1/env_p");
    await openMenu("環境 production 的更多操作", "移除 Compose");
    const dialog = await screen.findByRole("dialog", { name: "移除 Compose shop-production-app？" });
    await userEvent.type(within(dialog).getByLabelText("輸入 shop-production-app 確認"), "shop-production-app{Enter}");
    expect(await within(dialog).findByText(/這個環境還有工作沒跑完/)).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "看是哪個工作" })).toHaveAttribute("href", "/activity?job=job_7");
  });

  it("someone who may not change the project sees the entries locked with the reason", async () => {
    const c = core("viewer");
    renderAt("/projects/prj_1/env_p");
    await userEvent.click(await screen.findByRole("button", { name: "shop 的更多操作" }));
    const item = await screen.findByRole("menuitem", { name: "刪除專案" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    // Read out with the entry: a screen reader does not stop at the line below the entries.
    expect(item).toHaveAccessibleDescription("需要 projects:write 權限");
    await userEvent.click(item);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(c.calls.filter((x) => x.method !== "GET")).toHaveLength(0);
  });
});

describe("leaving the editor with unsaved changes (ticket 044.4)", () => {
  it("asks before another environment is opened; staying keeps the edit, leaving drops it", async () => {
    core();
    const router = renderAt("/projects/prj_1/env_p/compose");
    await screen.findByRole("heading", { name: "編輯 Compose" });
    await userEvent.type(screen.getByLabelText("工作目錄"), "app");
    await userEvent.click(screen.getByRole("link", { name: /staging/ }));
    const ask = await screen.findByRole("dialog", { name: "還有沒儲存的修改" });
    expect(router.state.location.pathname).toBe("/projects/prj_1/env_p/compose");
    await userEvent.click(within(ask).getByRole("button", { name: "繼續編輯" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText("工作目錄")).toHaveValue("app");
    await userEvent.click(screen.getByRole("link", { name: /staging/ }));
    await userEvent.click(
      within(await screen.findByRole("dialog", { name: "還有沒儲存的修改" })).getByRole("button", {
        name: "離開，不儲存",
      }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_s"));
  });

  it("an editor nothing was changed in lets you leave without asking", async () => {
    core();
    const router = renderAt("/projects/prj_1/env_p/compose");
    await screen.findByRole("heading", { name: "編輯 Compose" });
    await userEvent.click(screen.getByRole("link", { name: /staging/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_s"));
    expect(screen.queryByRole("dialog", { name: "還有沒儲存的修改" })).toBeNull();
  });

  it("saving an edit leaves the editor without being asked about the edit that was just saved", async () => {
    const c = core("owner", {
      [`PUT ${E}/compose`]: { status: 200, body: { unit: { ...unit, version: 4, workingDir: "app" }, analysis } },
    });
    const router = renderAt("/projects/prj_1/env_p/compose");
    await screen.findByRole("heading", { name: "編輯 Compose" });
    await userEvent.type(screen.getByLabelText("工作目錄"), "app");
    await userEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(c.callsTo(`PUT ${E}/compose`)).toHaveLength(1));
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_p"));
    expect(screen.queryByRole("dialog", { name: "還有沒儲存的修改" })).toBeNull();
  });

  it("dropping an edit after a conflict is not asked about a second time", async () => {
    core("owner", {
      [`PUT ${E}/compose`]: apiError(412, "VERSION_MISMATCH", { details: { currentVersion: 4 } }),
    });
    const router = renderAt("/projects/prj_1/env_p/compose");
    await screen.findByRole("heading", { name: "編輯 Compose" });
    await userEvent.type(screen.getByLabelText("工作目錄"), "app");
    await userEvent.click(screen.getByRole("button", { name: "儲存" }));
    await userEvent.click(await screen.findByRole("button", { name: "放棄修改" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_p"));
    expect(screen.queryByRole("dialog", { name: "還有沒儲存的修改" })).toBeNull();
  });

  it("closing the tab with unsaved changes gets the browser's own question, and none once saved or untouched", async () => {
    core();
    renderAt("/projects/prj_1/env_p/compose");
    await screen.findByRole("heading", { name: "編輯 Compose" });
    const fire = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(fire()).toBe(false);
    await userEvent.type(screen.getByLabelText("工作目錄"), "app");
    expect(fire()).toBe(true);
  });
});

describe("bringing an earlier deployment back (ticket 046.2, CMP-011)", () => {
  const dep = (over: Record<string, unknown>) => ({
    unitId: "unit_1",
    unitVersion: 3,
    composeProject: "shop-production-app",
    manifestDigest: "x",
    nodeId: "n1",
    engineEnvironmentId: "env:/var/run/docker.sock",
    state: "succeeded",
    result: null,
    createdBy: "u1",
    startedAt: NOW,
    finishedAt: NOW,
    ...over,
  });
  const history = (rows: unknown[], role = "owner", over: Record<string, unknown> = {}) =>
    core(role, { [`GET ${E}/compose/deployments`]: { status: 200, body: { deployments: rows } }, ...over });
  const rowOf = async (revision: string) => (await screen.findByText(revision)).closest("tr")!;
  const three = [
    dep({ id: "dep_3", jobId: "job_3", revision: "rev3" }),
    dep({ id: "dep_2", jobId: "job_2", revision: "rev2", state: "failed", errorCode: "X", errorMessage: "y" }),
    dep({ id: "dep_1", jobId: "job_1", revision: "rev1" }),
  ];

  it("marks the revision that runs now and offers 回到這版 only on other healthy deployments", async () => {
    history(three);
    renderAt("/projects/prj_1/env_p/deploys");
    const current = await rowOf("rev3");
    expect(within(current).getByText("目前")).toBeInTheDocument();
    expect(within(current).queryByRole("button", { name: /回到修訂版/ })).toBeNull();
    expect(within(await rowOf("rev2")).queryByRole("button", { name: /回到修訂版/ })).toBeNull();
    expect(within(await rowOf("rev1")).getByRole("button", { name: "回到修訂版 rev1" })).toBeEnabled();
  });

  it("after a rollback the rolled-back-to deployment is the current one and cannot be restored again", async () => {
    history([
      dep({
        id: "dep_2",
        jobId: "job_2",
        revision: "rev2",
        state: "failed",
        errorCode: "X",
        errorMessage: "y",
        rolledBackTo: "dep_1",
      }),
      dep({ id: "dep_1", jobId: "job_1", revision: "rev1" }),
      dep({ id: "dep_0", jobId: "job_0", revision: "rev0" }),
    ]);
    renderAt("/projects/prj_1/env_p/deploys");
    expect(within(await rowOf("rev1")).getByText("目前")).toBeInTheDocument();
    expect(within(await rowOf("rev1")).queryByRole("button", { name: /回到修訂版/ })).toBeNull();
    expect(within(await rowOf("rev0")).getByRole("button", { name: "回到修訂版 rev0" })).toBeInTheDocument();
  });

  it("a deployment kept without its revision on the host, and one left in between, offer nothing misleading", async () => {
    history([
      dep({ id: "dep_2", jobId: "job_2", revision: "rev2", state: "failed", errorCode: "X", errorMessage: "y" }),
      dep({ id: "dep_1", jobId: "job_1", revision: "rev1" }),
      dep({ id: "dep_0", jobId: "job_0", revision: "rev0", manifestDigest: "" }),
    ]);
    renderAt("/projects/prj_1/env_p/deploys");
    // The latest failed without a rollback: nothing is marked as running now.
    await rowOf("rev1");
    expect(screen.queryByText("目前")).toBeNull();
    // rev1 may or may not be what runs: it can be restored. rev0 has no kept revision.
    expect(within(await rowOf("rev1")).getByRole("button", { name: "回到修訂版 rev1" })).toBeInTheDocument();
    expect(within(await rowOf("rev0")).queryByRole("button", { name: /回到修訂版/ })).toBeNull();
  });

  it("回到這版 makes a restore plan for that deployment and opens it; nothing runs yet", async () => {
    const restorePlan = plan({
      id: "pln_r",
      kind: "compose.restore",
      summary: "restore shop-production-app on hazel-tw-01 · production to revision rev1",
      risk: "medium",
      approval: { action: "projects:deploy", required: true, ownerRequired: false, autoApproved: false },
      checks: [{ id: "unit-files-unchanged", status: "warning", title: "unit-files-unchanged", detail: "raw" }],
      changes: [{ target: "compose-unit:unit_1", path: "revision", op: "change", before: "rev3", after: "rev1" }],
      affected: [{ kind: "compose-project", id: "shop-production-app", name: "shop-production-app", effect: "raw" }],
    });
    const c = history(three, "owner", {
      [`POST ${B}/change-plans`]: { status: 201, body: { plan: restorePlan } },
      [`GET ${B}/change-plans/pln_r`]: { status: 200, body: { plan: restorePlan } },
    });
    renderAt("/projects/prj_1/env_p/deploys");
    await userEvent.click(within(await rowOf("rev1")).getByRole("button", { name: "回到修訂版 rev1" }));
    await waitFor(() => expect(c.callsTo(`POST ${B}/change-plans`)).toHaveLength(1));
    expect(c.callsTo(`POST ${B}/change-plans`)[0]!.body).toEqual({
      kind: "compose.restore",
      params: { projectId: "prj_1", environmentId: "env_p", deploymentId: "dep_1" },
    });
    const panel = await screen.findByRole("region", { name: /^還原計畫/ });
    expect(within(panel).getByText(/主機上的修訂版：rev3 → rev1/)).toBeInTheDocument();
    expect(within(panel).getByText(/HazelminX 裡存的檔案維持現在的版本/)).toBeInTheDocument();
    expect(within(panel).getByText(/服務會用還原的修訂版重新建立/)).toBeInTheDocument();
    // Only the plan was made.
    expect(c.calls.filter((x) => x.method !== "GET")).toHaveLength(1);
  });

  it("approving a restore says the stored files are not changed back and that a failure is not undone", async () => {
    const restorePlan = plan({
      id: "pln_r",
      kind: "compose.restore",
      approval: { action: "projects:deploy", required: true, ownerRequired: false, autoApproved: false },
      checks: [],
    });
    history(three, "owner", { [`GET ${B}/change-plans/pln_r`]: { status: 200, body: { plan: restorePlan } } });
    renderAt("/projects/prj_1/env_p/deploys?plan=pln_r");
    const panel = await screen.findByRole("region", { name: /^還原計畫/ });
    await userEvent.click(within(panel).getByRole("button", { name: "批准" }));
    const dialog = await screen.findByRole("dialog", { name: /回到較早的版本/ });
    expect(within(dialog).getByText(/Compose 檔案不會跟著改回去/)).toBeInTheDocument();
    expect(within(dialog).getByText(/還原失敗時不會自動再回到別的版本/)).toBeInTheDocument();
  });

  it("a restore that was run is shown as one, and an account without projects:deploy sees the button locked", async () => {
    const c = history(
      [dep({ id: "dep_r", jobId: "job_r", revision: "rev1", restoredFrom: "dep_1" }), ...three],
      "viewer",
    );
    renderAt("/projects/prj_1/env_p/deploys");
    const rows = await screen.findAllByText("rev1");
    expect(within(rows[0]!.closest("tr")!).getByText("還原：回到 rev1")).toBeInTheDocument();
    expect(within(rows[0]!.closest("tr")!).getByText("目前")).toBeInTheDocument();
    // rev3 is no longer running and could be restored, by someone who may deploy.
    const rev3 = await rowOf("rev3");
    const locked = within(rev3).getByRole("button", { name: /回到這版|回到修訂版 rev3/ });
    expect(locked).toBeDisabled();
    expect(c.calls.filter((x) => x.method !== "GET")).toHaveLength(0);
  });
});
