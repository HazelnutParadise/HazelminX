import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../app/App";
import { routes } from "../app/routes";
import { initI18n } from "../i18n";
import { apiError, fakeCore } from "../test/fakeCore";
import { claimedHost, enrollment, list, node, NOW, ROLES } from "./fixtures";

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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const B = "/management/v1";
const user = {
  id: "u1",
  username: "tim",
  displayName: "",
  status: "active",
  createdAt: NOW,
  updatedAt: NOW,
  version: 1,
};

function session(role = "owner") {
  return {
    status: 200,
    body: {
      kind: "session",
      user,
      assignments: [{ id: "a1", userId: "u1", role, scope: { kind: "global", id: "*" }, createdAt: NOW }],
      secondFactorEnrollmentRequired: false,
    },
  };
}

const tw = node({ id: "tw-01", name: "hazel-tw-01", tags: ["production"], group: "taipei" });
const jp = node({
  id: "jp-02",
  name: "hazel-jp-02",
  connection: {
    state: "offline",
    lastContactAt: "2026-11-12T03:41:18Z",
    clockSkewSeconds: null,
    clockSkewWarning: false,
  } as never,
  pendingSync: ["certificate-rotation"],
  certificate: { serial: "9", notAfter: "2026-11-24T00:00:00Z", state: "expiring", expiresInDays: 12 } as never,
});
const mini = node({
  id: "mini",
  name: "lab-mini",
  tags: ["lab"],
  connection: { state: "offline", lastContactAt: "2026-11-12T03:00:00Z" } as never,
  maintenance: { enabled: true, reason: "disk swap", since: "2026-11-12T02:00:00Z" } as never,
});

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders status={{}}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

function renderAtWithHandle(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(
    <AppProviders status={{}}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
}

function coreWith(nodes = [tw, jp, mini], role = "owner") {
  return fakeCore({
    [`GET ${B}/auth/session`]: session(role),
    [`GET ${B}/roles`]: { status: 200, body: ROLES },
    [`GET ${B}/nodes`]: { status: 200, body: list(nodes) },
    ...Object.fromEntries(nodes.map((n) => [`GET ${B}/nodes/${n.id}`, { status: 200, body: { node: n } }])),
  });
}

const h1 = (name: string) => screen.findByRole("heading", { level: 1, name });

/** The four answers of a confirmation, by question (DESIGN.md 確認框的內容). */
function factsOf(dialog: HTMLElement): Record<string, string> {
  const out: Record<string, string> = {};
  dialog.querySelectorAll(".hx-facts dt").forEach((dt) => {
    out[dt.textContent ?? ""] = dt.nextElementSibling?.textContent ?? "";
  });
  return out;
}
const QUESTIONS = ["會改什麼", "會不會中斷", "不受影響", "反悔的話"];

describe("host list", () => {
  it("shows each host's status, last contact, certificate and what has not reached it", async () => {
    coreWith();
    renderAt("/nodes");
    await h1("主機");
    const table = await screen.findByRole("table");
    const row = (name: string) => within(table).getByRole("link", { name }).closest("tr")!;
    expect(within(row("hazel-tw-01")).getByText("連線中")).toBeInTheDocument();
    expect(within(row("hazel-jp-02")).getByText("沒有回應")).toBeInTheDocument();
    expect(within(row("hazel-jp-02")).getByText("通道中斷")).toBeInTheDocument();
    expect(within(row("hazel-jp-02")).getByText("即將到期 · 剩 12 天")).toBeInTheDocument();
    expect(within(row("hazel-jp-02")).getByText("新憑證")).toBeInTheDocument();
    expect(within(row("lab-mini")).getByText("維護中")).toBeInTheDocument();
    expect(within(row("hazel-tw-01")).getByText("production")).toBeInTheDocument();
    expect(within(row("hazel-jp-02")).getByRole("time")).toHaveAttribute("datetime", "2026-11-12T03:41:18Z");
    expect(document.body.textContent).not.toMatch(/關機|已停止/);
  });

  it("feeds the shell's host bar with hosts that stopped answering, leaving maintenance out", async () => {
    coreWith();
    renderAt("/");
    const bar = await screen.findByRole("status", { name: "主機狀態" });
    expect(within(bar).getByText("1 台主機沒有回應")).toBeInTheDocument();
    expect(within(bar).getByRole("link", { name: "hazel-jp-02" })).toHaveAttribute("href", "/nodes/jp-02");
    expect(within(bar).queryByText("lab-mini")).toBeNull();
    expect(within(bar).getByRole("link", { name: "全部主機" })).toHaveAttribute("href", "/nodes?status=unreachable");
  });

  it("has no host bar when every host answers", async () => {
    coreWith([tw]);
    renderAt("/");
    await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/nodes?limit=200"), expect.anything()),
    );
    expect(screen.queryByRole("status", { name: "主機狀態" })).toBeNull();
  });

  it("filters by status from the URL and by search, keeping the conditions in the URL", async () => {
    coreWith();
    const router = renderAt("/nodes?status=unreachable");
    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getAllByRole("link")).toHaveLength(1));
    expect(within(table).getByRole("link", { name: "hazel-jp-02" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "沒有回應" })).toHaveAttribute("aria-pressed", "true");

    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "維護中" }));
    await waitFor(() => expect(router.state.location.search).toBe("?status=maintenance"));
    await waitFor(() =>
      expect(within(screen.getByRole("table")).getByRole("link", { name: "lab-mini" })).toBeInTheDocument(),
    );

    await u.type(screen.getByLabelText("搜尋"), "lab");
    await waitFor(() => expect(router.state.location.search).toBe("?q=lab&status=maintenance"));
    const urls = () => (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => String(c[0]));
    await waitFor(() => expect(urls()).toContain(`${B}/nodes?q=lab&limit=200`));
  });

  it("says which conditions matched nothing and clears them", async () => {
    coreWith();
    const router = renderAt("/nodes?status=never&tag=lab");
    expect(await screen.findByText("沒有符合條件的主機")).toBeInTheDocument();
    expect(screen.getByText("目前的條件：從未連線、標籤 lab")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "清除篩選" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByRole("link", { name: "hazel-tw-01" })).toBeInTheDocument();
  });

  it("shows the empty state with the add button when there are no hosts", async () => {
    coreWith([]);
    renderAt("/nodes");
    expect(await screen.findByText("還沒有主機")).toBeInTheDocument();
    const add = screen.getAllByRole("link", { name: "新增主機" });
    expect(add.length).toBeGreaterThan(0);
    expect(add[0]).toHaveAttribute("href", "/nodes/new");
  });

  it("disables writes with the reason for an account without nodes:write", async () => {
    coreWith([tw], "auditor");
    renderAt("/nodes");
    await screen.findByRole("table");
    const add = await screen.findByRole("button", { name: /新增主機/ });
    expect(add).toBeDisabled();
    expect(add).toHaveTextContent("需要主機的寫入權限");
    await userEvent.setup().click(screen.getByRole("button", { name: "hazel-tw-01 的更多操作" }));
    const item = await screen.findByRole("menuitem", { name: /改名與標籤/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
  });
});

describe("add host", () => {
  function addCore() {
    const core = coreWith([tw]);
    let state = enrollment();
    core.on(`POST ${B}/node-enrollments`, () => ({
      status: 201,
      body: { enrollment: state, code: "HZX-7Q4M-2KD9-PX81-C3VB" },
    }));
    core.on(`GET ${B}/node-enrollments/enr-1`, () => ({ status: 200, body: { enrollment: state } }));
    return {
      core,
      set: (next: Partial<typeof state>) => {
        state = { ...state, ...next };
      },
    };
  }

  it("creates a one-time code, shows the command once and waits for the host", async () => {
    const { core } = addCore();
    const router = renderAt("/nodes/new");
    await h1("新增主機");
    const u = userEvent.setup();
    await u.type(screen.getByLabelText("顯示名稱"), "lab-pi-02");
    await u.type(screen.getByLabelText("標籤"), "lab, arm64");
    await u.click(screen.getByRole("button", { name: "產生註冊碼" }));
    const cmd = await screen.findByLabelText("註冊指令");
    expect(cmd).toHaveTextContent("--code HZX-7Q4M-2KD9-PX81-C3VB");
    expect(cmd.textContent).toMatch(/--core-url https:\/\/localhost:9801/);
    expect(screen.getByText("註冊碼只顯示這一次。離開或重新整理這一頁之後就看不到了。")).toBeInTheDocument();
    expect(screen.getByText(/^還有 \d+:\d\d 有效$|^即將失效$/)).toBeInTheDocument();
    expect(screen.getByText("等待主機使用這個註冊碼…")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?enrollment=enr-1");
    expect(core.callsTo(`POST ${B}/node-enrollments`)[0]!.body).toEqual({
      name: "lab-pi-02",
      tags: ["lab", "arm64"],
      group: "",
      ttlSeconds: 600,
    });
  });

  it("never shows the code again after the page is opened anew", async () => {
    addCore();
    renderAt("/nodes/new?enrollment=enr-1");
    expect(await screen.findByText(/註冊碼只在產生時顯示一次/)).toBeInTheDocument();
    expect(screen.queryByLabelText("註冊指令")).toBeNull();
    expect(document.body.textContent).not.toContain("HZX-7Q4M-2KD9");
    expect(screen.getByText("7Q4M")).toBeInTheDocument();
  });

  it("withdraws a code nobody used and offers a new one", async () => {
    const { core, set } = addCore();
    core.on(`DELETE ${B}/node-enrollments/enr-1`, () => {
      set({ state: "revoked", revokedAt: "2026-11-12T03:43:00Z" });
      return { status: 200, body: { enrollment: enrollment({ state: "revoked", revokedAt: "2026-11-12T03:43:00Z" }) } };
    });
    renderAt("/nodes/new?enrollment=enr-1");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "收回這個註冊碼" }));
    expect(await screen.findByText("註冊碼已收回")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "重新產生註冊碼" }));
    expect(await screen.findByRole("button", { name: "產生註冊碼" })).toBeInTheDocument();
  });

  it.each([
    ["expired", "註冊碼過期了，沒有主機使用"],
    ["rejected", "已拒絕這台主機"],
    ["approval_expired", "24 小時內沒有人核對，這次註冊已失效"],
  ])("says when the enrollment ended as %s", async (state, text) => {
    const { set } = addCore();
    set({ state });
    renderAt("/nodes/new?enrollment=enr-1");
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新產生註冊碼" })).toBeInTheDocument();
  });

  it("shows what the host reported once it used the code, then approves it", async () => {
    const { core, set } = addCore();
    set({ state: "pending_approval", host: claimedHost });
    core.on(`POST ${B}/node-enrollments/enr-1/approve`, () => {
      set({ state: "approved", nodeId: "new-1", decidedAt: NOW });
      return { status: 200, body: { node: node({ id: "new-1", name: "lab-pi-02" }) } };
    });
    renderAt("/nodes/new?enrollment=enr-1");
    expect(await screen.findByText("lab-pi-02", { selector: "dd" })).toBeInTheDocument();
    for (const v of ["5c1e0000a09f", "Debian 13 · arm64", "0.1.0", "203.0.113.61", "SHA256:3f0b91de"])
      expect(screen.getByText(v, { selector: "dd" })).toBeInTheDocument();
    expect(screen.getByText("沒有相同金鑰或相同 machine-id 的既有主機。")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "是這台，加入" }));
    expect(await screen.findByText("lab-pi-02 已加入")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看這台主機" })).toHaveAttribute("href", "/nodes/new-1");
    expect(core.callsTo(`POST ${B}/node-enrollments/enr-1/approve`)[0]!.body).toEqual({});
  });

  it("requires choosing to replace the host with the same machine-id or to add a new one", async () => {
    const { core, set } = addCore();
    set({
      state: "pending_approval",
      host: claimedHost,
      matchingNodes: [
        { nodeId: "tw-01", name: "hazel-tw-01", state: "active", reason: "same_machine_id", keyRetired: false },
      ],
    });
    core.on(`POST ${B}/node-enrollments/enr-1/approve`, () => ({ status: 200, body: { node: tw } }));
    renderAt("/nodes/new?enrollment=enr-1");
    const approve = await screen.findByRole("button", { name: "是這台，加入" });
    expect(approve).toBeDisabled();
    expect(screen.getByText("同一個 machine-id")).toBeInTheDocument();
    const u = userEvent.setup();
    await u.click(screen.getByRole("radio", { name: /取代 hazel-tw-01/ }));
    expect(approve).toBeEnabled();
    await u.click(approve);
    await waitFor(() =>
      expect(core.callsTo(`POST ${B}/node-enrollments/enr-1/approve`)[0]!.body).toEqual({ replaceNodeId: "tw-01" }),
    );
  });

  it("sends asNewNode when the host is added as a new one", async () => {
    const { core, set } = addCore();
    set({
      state: "pending_approval",
      host: claimedHost,
      matchingNodes: [
        { nodeId: "tw-01", name: "hazel-tw-01", state: "active", reason: "same_machine_id", keyRetired: false },
      ],
    });
    core.on(`POST ${B}/node-enrollments/enr-1/approve`, () => ({ status: 200, body: { node: tw } }));
    renderAt("/nodes/new?enrollment=enr-1");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("radio", { name: /當成新主機/ }));
    await u.click(screen.getByRole("button", { name: "是這台，加入" }));
    await waitFor(() =>
      expect(core.callsTo(`POST ${B}/node-enrollments/enr-1/approve`)[0]!.body).toEqual({ asNewNode: true }),
    );
  });

  it("blocks approving a retired key and says the host needs a new one", async () => {
    const { set } = addCore();
    set({
      state: "pending_approval",
      host: claimedHost,
      matchingNodes: [
        {
          nodeId: "tw-01",
          name: "hazel-tw-01",
          state: "revoked",
          reason: "same_key",
          keyRetired: true,
          keyRetiredReason: "revoked",
        },
      ],
    });
    renderAt("/nodes/new?enrollment=enr-1");
    expect(await screen.findByRole("button", { name: "是這台，加入" })).toBeDisabled();
    expect(screen.getByText(/核准一定會被拒/)).toBeInTheDocument();
    expect(screen.getByText(/--new-identity/)).toBeInTheDocument();
    expect(screen.getByText("已撤銷")).toBeInTheDocument();
  });

  it("rejects the host after a confirmation", async () => {
    const { core, set } = addCore();
    set({ state: "pending_approval", host: claimedHost });
    core.on(`POST ${B}/node-enrollments/enr-1/reject`, () => {
      set({ state: "rejected", decidedAt: NOW });
      return { status: 200, body: { enrollment: enrollment({ state: "rejected", decidedAt: NOW }) } };
    });
    renderAt("/nodes/new?enrollment=enr-1");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "不是，拒絕" }));
    const dialog = await screen.findByRole("dialog", { name: "拒絕 lab-pi-02" });
    expect(within(dialog).getByText("這個註冊碼已經用掉，不能再用。")).toBeInTheDocument();
    await u.click(within(dialog).getByRole("button", { name: "拒絕 lab-pi-02" }));
    expect(await screen.findByText("已拒絕這台主機")).toBeInTheDocument();
  });

  it("moves from waiting to the check by itself when the host uses the code", async () => {
    const { set } = addCore();
    renderAt("/nodes/new?enrollment=enr-1");
    await screen.findByText("等待主機使用這個註冊碼…");
    set({ state: "pending_approval", host: claimedHost });
    expect(await screen.findByText("SHA256:3f0b91de", {}, { timeout: 5000 })).toBeInTheDocument();
  });
});

describe("host actions", () => {
  async function openAction(name: string, actionName: string) {
    renderAt("/nodes");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: `${name} 的更多操作` }));
    await u.click(await screen.findByRole("menuitem", { name: actionName }));
    return { u, dialog: await screen.findByRole("dialog") };
  }

  it("labels a host with a purpose level, sending only what changed (ROB-005)", async () => {
    const core = coreWith();
    core.on(`PATCH ${B}/nodes/tw-01`, { status: 200, body: { node: { ...tw, purpose: "production", version: 2 } } });
    const { u, dialog } = await openAction("hazel-tw-01", "改名與標籤");
    await u.click(within(dialog).getByRole("combobox", { name: "用途等級" }));
    await u.click(await screen.findByRole("option", { name: "正式" }));
    await u.click(within(dialog).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(core.callsTo(`PATCH ${B}/nodes/tw-01`)).toHaveLength(1));
    expect(core.callsTo(`PATCH ${B}/nodes/tw-01`)[0]!.body).toEqual({ purpose: "production" });
  });

  it("shows the level next to a labelled host in the list and on its page, and nothing for an unlabelled one", async () => {
    const core = coreWith();
    const labelled = { ...tw, purpose: "production" };
    core.on(`GET ${B}/nodes`, { status: 200, body: list([labelled, { ...tw, id: "jp-02", name: "hazel-jp-02" }]) });
    core.on(`GET ${B}/nodes/tw-01`, { status: 200, body: { node: labelled } });
    renderAt("/nodes");
    const row = (await screen.findByRole("link", { name: "hazel-tw-01" })).closest("tr")!;
    expect(within(row).getByText("正式")).toBeInTheDocument();
    const other = screen.getByRole("link", { name: "hazel-jp-02" }).closest("tr")!;
    expect(other.querySelector(".hx-purpose")).toBeNull();
  });

  it("renames and re-tags with the version read, and reloads after someone else changed the host", async () => {
    const core = coreWith();
    let first = true;
    core.on(`PATCH ${B}/nodes/tw-01`, () => {
      if (first) {
        first = false;
        // What Core sends (api.versionConflict): the saved values next to the ones in this edit.
        return apiError(412, "VERSION_MISMATCH", {
          details: {
            currentVersion: 4,
            current: { name: "hazel-tw-01", group: "osaka" },
            yours: { name: "tw-main" },
            conflictingFields: [],
          },
        });
      }
      return { status: 200, body: { node: { ...tw, name: "tw-main", version: 5 } } };
    });
    core.on(`GET ${B}/nodes/tw-01`, { status: 200, body: { node: { ...tw, group: "osaka", version: 4 } } });
    const { u, dialog } = await openAction("hazel-tw-01", "改名與標籤");
    const name = within(dialog).getByLabelText("顯示名稱");
    await u.clear(name);
    await u.type(name, "tw-main");
    await u.click(within(dialog).getByRole("button", { name: "儲存" }));
    // T-030: the edit is not sent over theirs; both versions are shown and the person chooses.
    const conflict = await within(dialog).findByRole("alert");
    expect(conflict).toHaveTextContent("別人在你讀取之後改過這份資料");
    expect(conflict).toHaveTextContent("目前存的是第 4 版");
    const row = within(conflict).getByRole("row", { name: /顯示名稱/ });
    expect(
      within(row)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["tw-main", "hazel-tw-01"]);
    expect(within(conflict).getByRole("button", { name: "放棄修改" })).toBeInTheDocument();
    await u.click(within(conflict).getByRole("button", { name: "載入目前版本再改" }));
    await waitFor(() => expect(within(dialog).getByLabelText("群組")).toHaveValue("osaka"));
    await u.clear(within(dialog).getByLabelText("顯示名稱"));
    await u.type(within(dialog).getByLabelText("顯示名稱"), "tw-main");
    await u.click(within(dialog).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const patches = core.callsTo(`PATCH ${B}/nodes/tw-01`);
    expect(patches.map((c) => c.body)).toEqual([{ name: "tw-main" }, { name: "tw-main" }]);
    const headers = (fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls
      .filter((c) => String(c[0]).endsWith("/nodes/tw-01") && c[1]?.method === "PATCH")
      .map((c) => new Headers(c[1].headers).get("If-Match"));
    expect(headers).toEqual(['"v3"', '"v4"']);
  });

  it("asks before closing a dialog with unsaved input", async () => {
    coreWith();
    const { u, dialog } = await openAction("hazel-tw-01", "改名與標籤");
    await u.type(within(dialog).getByLabelText("群組"), "x");
    await u.keyboard("{Escape}");
    expect(await within(dialog).findByText("輸入的內容還沒儲存。")).toBeInTheDocument();
    await u.click(within(dialog).getByRole("button", { name: "不儲存，關閉" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("starts maintenance and lists the jobs that keep running", async () => {
    const core = coreWith();
    core.on(`PUT ${B}/nodes/tw-01/maintenance`, () => ({
      status: 200,
      body: {
        node: { ...tw, maintenance: { enabled: true, reason: "kernel", since: NOW } },
        affectedJobs: [{ id: "job-7", kind: "packages.upgrade", state: "running" }],
      },
    }));
    const { u, dialog } = await openAction("hazel-tw-01", "進入維護");
    expect(within(dialog).getByText(/從現在起，這台主機的新工作會被擋下。/)).toBeInTheDocument();
    await u.type(within(dialog).getByLabelText("原因"), "kernel");
    await u.click(within(dialog).getByRole("button", { name: "進入維護 hazel-tw-01" }));
    const done = await screen.findByRole("dialog", { name: "hazel-tw-01 已進入維護" });
    expect(within(done).getByRole("link", { name: "packages.upgrade" })).toHaveAttribute("href", "/activity?job=job-7");
    expect(within(done).getByText("執行中")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/packages\.upgrade.*running/);
    expect(core.callsTo(`PUT ${B}/nodes/tw-01/maintenance`)[0]!.body).toEqual({ enabled: true, reason: "kernel" });
  });

  it("ends maintenance", async () => {
    const core = coreWith();
    core.on(`PUT ${B}/nodes/mini/maintenance`, {
      status: 200,
      body: { node: { ...mini, maintenance: { enabled: false } }, affectedJobs: [] },
    });
    const { u, dialog } = await openAction("lab-mini", "結束維護");
    expect(within(dialog).getByText(/接著自動重新檢查/)).toBeInTheDocument();
    await u.click(within(dialog).getByRole("button", { name: "結束維護 lab-mini" }));
    await waitFor(() =>
      expect(core.callsTo(`PUT ${B}/nodes/mini/maintenance`)[0]!.body).toEqual({ enabled: false, reason: "" }),
    );
  });

  it("rotates a certificate and says an offline host gets it later", async () => {
    const core = coreWith();
    core.on(`POST ${B}/nodes/jp-02/rotate-certificate`, { status: 200, body: { node: jp } });
    const { u, dialog } = await openAction("hazel-jp-02", "輪替憑證");
    expect(within(dialog).getByText(/主機不在線，新憑證會在它下次連線時送出。/)).toBeInTheDocument();
    expect(within(dialog).getByText(/新憑證送達且主機用它連線之前，新舊兩張都有效。/)).toBeInTheDocument();
    await u.click(within(dialog).getByRole("button", { name: "輪替 hazel-jp-02 的憑證" }));
    await waitFor(() => expect(core.callsTo(`POST ${B}/nodes/jp-02/rotate-certificate`)).toHaveLength(1));
  });

  it("revokes only after the host's name is typed, listing the consequences", async () => {
    const core = coreWith();
    core.on(`POST ${B}/nodes/jp-02/revoke`, { status: 200, body: { node: { ...jp, state: "revoked" } } });
    const { u, dialog } = await openAction("hazel-jp-02", "撤銷");
    for (const s of [/之後它再也連不回來。/, /送給它的新工作一律被擋下。/])
      expect(within(dialog).getByText(s)).toBeInTheDocument();
    // Not connected: nothing is cut off now, the revocation waits for its next connection.
    expect(within(dialog).getByText(/下次連線時送達/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/這台主機的連線立刻中斷/)).toBeNull();
    const confirm = within(dialog).getByRole("button", { name: "撤銷 hazel-jp-02" });
    expect(confirm).toBeDisabled();
    await u.type(within(dialog).getByLabelText("輸入 hazel-jp-02 確認"), "hazel-jp-0");
    expect(confirm).toBeDisabled();
    await u.type(within(dialog).getByLabelText("輸入 hazel-jp-02 確認"), "2");
    await u.type(within(dialog).getByLabelText("原因"), "key leaked");
    await u.click(confirm);
    await waitFor(() =>
      expect(core.callsTo(`POST ${B}/nodes/jp-02/revoke`)[0]!.body).toEqual({ reason: "key leaked" }),
    );
  });

  it.each([
    ["進入維護", "讓 hazel-tw-01 進入維護？"],
    ["輪替憑證", "輪替 hazel-tw-01 的憑證？"],
    ["撤銷", "撤銷 hazel-tw-01？"],
    ["不再管理", "不再管理 hazel-tw-01？"],
  ])("%s names the host and answers the four questions", async (action, title) => {
    coreWith();
    const { dialog } = await openAction("hazel-tw-01", action);
    expect(dialog).toHaveAccessibleName(title);
    const facts = factsOf(dialog);
    expect(Object.keys(facts)).toEqual(QUESTIONS);
    for (const q of QUESTIONS) expect(facts[q], q).not.toBe("");
  });

  it("offers maintenance as the safer way next to revoking, and nothing is revoked by taking it", async () => {
    const core = coreWith();
    const { u, dialog } = await openAction("hazel-tw-01", "撤銷");
    await u.click(within(dialog).getByRole("button", { name: "改成進入維護" }));
    expect(await screen.findByRole("dialog", { name: "讓 hazel-tw-01 進入維護？" })).toBeInTheDocument();
    expect(core.callsTo(`POST ${B}/nodes/tw-01/revoke`)).toHaveLength(0);
  });

  it("tells a connected host's revocation cuts it off now, without the not-connected line", async () => {
    coreWith();
    const { dialog } = await openAction("hazel-tw-01", "撤銷");
    expect(within(dialog).getByText(/這台主機的連線立刻中斷/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/下次連線時送達/)).toBeNull();
  });

  it("keeps the four removal modes apart and only offers the one Core can do", async () => {
    const core = coreWith();
    core.on(`POST ${B}/nodes/tw-01/remove`, { status: 200, body: { node: { ...tw, state: "removed" } } });
    const { u, dialog } = await openAction("hazel-tw-01", "不再管理");
    expect(within(dialog).getByRole("radio", { name: /^不再管理/ })).toBeChecked();
    for (const [mode, ticket] of [
      ["移除 Agent", "037"],
      ["移除叢集節點", "043、087"],
      ["刪除工作負載", "040、044、052"],
    ]) {
      const r = within(dialog).getByRole("radio", { name: new RegExp(`^${mode}`) });
      expect(r).toBeDisabled();
      expect(r).toHaveAccessibleDescription(`目前做不到：HazelminX 伺服器還沒有這項動作，由票 ${ticket} 提供。`);
    }
    expect(within(dialog).getByText("主機本身、Agent 和上面的應用與資料")).toBeInTheDocument();
    await u.click(within(dialog).getByRole("button", { name: "不再管理 hazel-tw-01" }));
    await waitFor(() => expect(core.callsTo(`POST ${B}/nodes/tw-01/remove`)[0]!.body).toEqual({ mode: "unmanage" }));
  });
});

describe("host page: control generation (decision 0040)", () => {
  const withControl = (control: Record<string, unknown> | undefined) => {
    const c = coreWith([tw]);
    c.on(`GET ${B}/nodes/${tw.id}`, { status: 200, body: control ? { node: tw, control } : { node: tw } });
    renderAt(`/nodes/${tw.id}/settings`);
  };

  it("a host that confirmed the current generation is controlled by this server", async () => {
    withControl({ state: "confirmed", currentGeneration: 1764410400, claimedGeneration: 1764410400 });
    expect(await screen.findByText("由這台伺服器控制")).toBeInTheDocument();
    expect(screen.getByText(/較舊的伺服器的命令會被它拒絕/)).toBeInTheDocument();
  });

  it("a host that has not confirmed yet says an older server can still command it", async () => {
    withControl({ state: "pending", currentGeneration: 1764410400, claimedGeneration: 1 });
    expect(await screen.findByText("尚未確認")).toBeInTheDocument();
    expect(screen.getByText(/較舊的伺服器還能對它下命令/)).toBeInTheDocument();
  });

  it("a host that refused this server says so, with when, and that no work is sent to it", async () => {
    withControl({
      state: "refused",
      currentGeneration: 1764410400,
      claimedGeneration: 1,
      refusedAt: "2026-11-29T09:30:00Z",
    });
    expect(await screen.findByText("已被另一台伺服器接管")).toBeInTheDocument();
    expect(screen.getByText(/2026\/11\/29.*這台伺服器不再對它送工作/)).toBeInTheDocument();
  });

  it("an answer without the standing, or with a state this screen does not know, shows no row", async () => {
    withControl(undefined);
    await h1(tw.name);
    expect(screen.queryByText("控制權")).toBeNull();
  });

  it("a state this screen does not know shows no row instead of a blank pill", async () => {
    withControl({ state: "handover", currentGeneration: 2, claimedGeneration: 1 });
    await h1(tw.name);
    await screen.findByText("連線");
    expect(screen.queryByText("控制權")).toBeNull();
  });
});

describe("host page", () => {
  it("shows the revocation still waiting to reach an offline host", async () => {
    const revoked = node({
      id: "jp-02",
      name: "hazel-jp-02",
      state: "revoked",
      connection: { state: "offline", lastContactAt: "2026-11-12T03:41:18Z" } as never,
      revocation: { requestedAt: NOW, reason: "key leaked", by: "u1", pending: true } as never,
      pendingSync: ["revocation"],
    });
    coreWith([revoked]);
    renderAt("/nodes/jp-02/settings");
    await h1("hazel-jp-02");
    expect(screen.getAllByText("已撤銷 · 待送達").length).toBeGreaterThan(0);
    expect(screen.getAllByText("待送達").length).toBeGreaterThan(0);
    expect(screen.getByText("key leaked")).toBeInTheDocument();
  });

  it("shows the propagation delay once the revocation reached the host", async () => {
    const revoked = node({
      id: "jp-02",
      name: "hazel-jp-02",
      state: "revoked",
      revocation: {
        requestedAt: NOW,
        reason: "",
        by: "u1",
        pending: false,
        agentNotifiedAt: NOW,
        propagationSeconds: 90,
      } as never,
    });
    coreWith([revoked]);
    renderAt("/nodes/jp-02/settings");
    expect(await screen.findByText("90 秒")).toBeInTheDocument();
  });

  it("shows a failed re-check after maintenance and runs it again", async () => {
    const failed = node({
      id: "tw-01",
      name: "hazel-tw-01",
      maintenance: {
        enabled: false,
        reason: "",
        endedAt: NOW,
        checkedAt: NOW,
        recheck: {
          state: "failed",
          requestedAt: NOW,
          finishedAt: NOW,
          identityMatches: false,
          detail: "agent answered for another node",
        },
      } as never,
    });
    const core = coreWith([failed]);
    const pending = {
      ...failed,
      maintenance: { ...failed.maintenance, recheck: { state: "pending", requestedAt: NOW, identityMatches: false } },
    };
    core.on(`POST ${B}/nodes/tw-01/recheck`, () => {
      core.on(`GET ${B}/nodes/tw-01`, { status: 200, body: { node: pending } });
      return { status: 200, body: { node: pending } };
    });
    renderAt("/nodes/tw-01/settings");
    expect(await screen.findByText("失敗")).toBeInTheDocument();
    expect(screen.getByText("agent answered for another node")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "再檢查一次" }));
    expect(await screen.findByText("等待主機連線")).toBeInTheDocument();
  });

  it("shows a rotation that failed with its reason", async () => {
    const n = node({
      id: "tw-01",
      name: "hazel-tw-01",
      certificate: {
        serial: "1",
        notAfter: "2027-01-01T00:00:00Z",
        state: "valid",
        expiresInDays: 50,
        rotation: {
          newSerial: "2",
          newNotAfter: "2027-04-01T00:00:00Z",
          requestedAt: NOW,
          error: "agent refused the certificate",
        },
      } as never,
    });
    coreWith([n]);
    renderAt("/nodes/tw-01/settings");
    expect(await screen.findByText("輪替失敗")).toBeInTheDocument();
    expect(screen.getByText(/agent refused the certificate/)).toBeInTheDocument();
  });

  it("says when the host does not exist", async () => {
    coreWith([]);
    renderAt("/nodes/nope/files");
    expect(await h1("找不到主機 nope")).toBeInTheDocument();
  });

  it("reads the host again every 10 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const core = coreWith([tw]);
    renderAt("/nodes/tw-01");
    await h1("hazel-tw-01");
    const before = core.callsTo(`GET ${B}/nodes/tw-01`).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    expect(core.callsTo(`GET ${B}/nodes/tw-01`).length).toBeGreaterThan(before);
  });
});

describe("review regressions", () => {
  it("keeps the search text with its trailing space and writes the URL once", async () => {
    coreWith();
    const router = renderAt("/nodes");
    await screen.findByRole("table");
    const u = userEvent.setup();
    const box = screen.getByLabelText("搜尋");
    await u.type(box, "hazel ");
    await waitFor(() => expect(router.state.location.search).toBe("?q=hazel"));
    let writes = 0;
    const stop = router.subscribe(() => writes++);
    await new Promise((r) => setTimeout(r, 1000));
    stop();
    expect(box).toHaveValue("hazel ");
    expect(writes).toBe(0);
  });

  it("takes the search text from the URL when it changes from outside", async () => {
    coreWith();
    const router = renderAt("/nodes?q=lab");
    await screen.findByRole("table");
    expect(screen.getByLabelText("搜尋")).toHaveValue("lab");
    await act(() => router.navigate("/nodes?q=tw"));
    await waitFor(() => expect(screen.getByLabelText("搜尋")).toHaveValue("tw"));
  });

  it("keeps the maintenance result when the host leaves the filtered list", async () => {
    const core = coreWith();
    core.on(`PUT ${B}/nodes/jp-02/maintenance`, () => {
      const after = node({ ...jp, maintenance: { enabled: true, reason: "", since: NOW } as never });
      core.on(`GET ${B}/nodes`, { status: 200, body: list([tw, after, mini]) });
      return {
        status: 200,
        body: { node: after, affectedJobs: [{ id: "job-7", kind: "packages.upgrade", state: "running" }] },
      };
    });
    renderAt("/nodes?status=unreachable");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "hazel-jp-02 的更多操作" }));
    await u.click(await screen.findByRole("menuitem", { name: "進入維護" }));
    await u.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "進入維護 hazel-jp-02" }));
    const done = await screen.findByRole("dialog", { name: "hazel-jp-02 已進入維護" });
    await waitFor(() => expect(screen.queryByRole("link", { name: "hazel-jp-02" })).toBeNull());
    expect(done).toBeInTheDocument();
    expect(within(done).getByRole("link", { name: "packages.upgrade" })).toBeInTheDocument();
  });

  it("keeps a half-typed revocation when the host reconnects and leaves the filtered list", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const core = coreWith();
    renderAt("/nodes?status=unreachable");
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await u.click(await screen.findByRole("button", { name: "hazel-jp-02 的更多操作" }));
    await u.click(await screen.findByRole("menuitem", { name: "撤銷" }));
    const dialog = await screen.findByRole("dialog");
    await u.type(within(dialog).getByLabelText("輸入 hazel-jp-02 確認"), "hazel");
    core.on(`GET ${B}/nodes`, {
      status: 200,
      body: list([tw, { ...jp, connection: { ...jp.connection, state: "online" } }, mini]),
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    await waitFor(() => expect(screen.queryByRole("link", { name: "hazel-jp-02" })).toBeNull());
    expect(within(screen.getByRole("dialog")).getByLabelText("輸入 hazel-jp-02 確認")).toHaveValue("hazel");
  });

  it("lets an account with nodes:write on one host change that host from the list", async () => {
    const core = coreWith();
    core.on(`GET ${B}/auth/session`, {
      status: 200,
      body: {
        kind: "session",
        user,
        assignments: [
          { id: "a1", userId: "u1", role: "auditor", scope: { kind: "global", id: "*" }, createdAt: NOW },
          { id: "a2", userId: "u1", role: "platform_admin", scope: { kind: "node", id: "tw-01" }, createdAt: NOW },
        ],
        secondFactorEnrollmentRequired: false,
      },
    });
    renderAt("/nodes");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "hazel-tw-01 的更多操作" }));
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "改名與標籤" })).not.toHaveAttribute("aria-disabled", "true"),
    );
    await u.keyboard("{Escape}");
    await u.click(screen.getByRole("button", { name: "hazel-jp-02 的更多操作" }));
    expect(await screen.findByRole("menuitem", { name: /改名與標籤/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: /新增主機/ })).toBeDisabled();
  });

  it("lists codes and hosts still enrolling, even before the first host joined", async () => {
    const pendingOne = enrollment({ id: "enr-2", codeId: "AB12", state: "pending_approval", host: claimedHost });
    const waitingOne = enrollment({ id: "enr-3", codeId: "CD34", name: "edge-1" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.startsWith(`${B}/node-enrollments?state=pending_approval`))
          return Response.json(list([pendingOne] as never));
        if (url.startsWith(`${B}/node-enrollments?state=waiting`)) return Response.json(list([waitingOne] as never));
        if (url.startsWith(`${B}/nodes`)) return Response.json(list([]));
        if (url.startsWith(`${B}/roles`)) return Response.json(ROLES);
        if (url.startsWith(`${B}/auth/session`)) return Response.json(session().body);
        return Response.json({ code: "NOT_FOUND", message: "x" }, { status: 404 });
      }),
    );
    renderAt("/nodes");
    expect(await screen.findByText("還沒有主機")).toBeInTheDocument();
    const panel = await screen.findByRole("region", { name: "註冊中 · 2" });
    expect(within(panel).getByText("等你核對")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "核對 lab-pi-02" })).toHaveAttribute(
      "href",
      "/nodes/new?enrollment=enr-2",
    );
    expect(within(panel).getByRole("link", { name: "開啟註冊碼 edge-1" })).toHaveAttribute(
      "href",
      "/nodes/new?enrollment=enr-3",
    );
  });

  it("does not read enrollments for an account without nodes:read on every host", async () => {
    const core = coreWith();
    core.on(`GET ${B}/auth/session`, {
      status: 200,
      body: {
        kind: "session",
        user,
        assignments: [
          { id: "a2", userId: "u1", role: "platform_admin", scope: { kind: "node", id: "tw-01" }, createdAt: NOW },
        ],
        secondFactorEnrollmentRequired: false,
      },
    });
    renderAt("/nodes");
    await screen.findByRole("table");
    await waitFor(() => expect(core.callsTo(`GET ${B}/roles`).length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 200));
    expect(core.callsTo(`GET ${B}/node-enrollments`)).toEqual([]);
  });

  it("keeps the enrollment and offers to try again when reading it fails", async () => {
    const core = coreWith([tw]);
    let fail = true;
    core.on(`GET ${B}/node-enrollments/enr-1`, () =>
      fail ? apiError(503, "PLATFORM_DEGRADED") : { status: 200, body: { enrollment: enrollment() } },
    );
    const router = renderAt("/nodes/new?enrollment=enr-1");
    expect(await screen.findByText("沒辦法讀取這個註冊")).toBeInTheDocument();
    fail = false;
    await userEvent.setup().click(screen.getByRole("button", { name: "再試一次" }));
    expect(await screen.findByText("等待主機使用這個註冊碼…")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?enrollment=enr-1");
  });
});

describe("restart and power off (SYS-010)", () => {
  const impact = {
    nodeId: "tw-01",
    connection: "online",
    hostsPlatform: "yes",
    unfinishedJobs: [{ id: "job-9", kind: "compose.deploy", state: "running" }],
    applications: [{ unitId: "unit_1", composeProject: "shop", revision: "rev_3", deployedAt: NOW }],
  };
  const plan = (checks: { id: string; status: string; detail?: string }[]) => ({
    plan: { id: "plan_1", digest: "sha256:abc", kind: "host.power", state: "awaiting_approval", checks },
  });
  async function openAction(name: string, actionName: string) {
    renderAt("/nodes");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: `${name} 的更多操作` }));
    await u.click(await screen.findByRole("menuitem", { name: actionName }));
    return { u, dialog: await screen.findByRole("dialog") };
  }

  it("shows what stops, makes a plan, and sends nothing to the host before the plan is approved", async () => {
    const core = coreWith();
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({ status: 200, body: impact }));
    core.on(`POST ${B}/change-plans`, () => ({
      status: 201,
      body: plan([
        { id: "unfinished-jobs", status: "warning", detail: "1 job(s) are still at work" },
        { id: "hosts-platform", status: "high_risk", detail: "the HazelminX server runs on this host" },
      ]),
    }));
    core.on(`POST ${B}/change-plans/plan_1/approve`, () => ({ status: 200, body: plan([]) }));
    core.on(`POST ${B}/change-plans/plan_1/execute`, () => ({ status: 202, body: { jobId: "job-77" } }));

    const { u, dialog } = await openAction("hazel-tw-01", "重新開機");
    expect(
      await within(dialog).findByText("HazelminX 伺服器也在這台主機上。主機回來之前，整個平台都無法使用。"),
    ).toBeInTheDocument();
    const facts = factsOf(dialog);
    expect(Object.keys(facts)).toEqual(QUESTIONS);
    expect(facts["會不會中斷"]).toContain("shop 會中斷，直到主機開回來。");
    expect(facts["會不會中斷"]).toContain("1 個還沒跑完的工作會被中斷。");
    // The lists behind the sentence are closed until asked for.
    const more = within(dialog).getByText("看細節").closest("details")!;
    expect(more.open).toBe(false);
    await u.click(within(dialog).getByText("看細節"));
    expect(more.open).toBe(true);
    expect(within(dialog).getByRole("link", { name: "compose.deploy" })).toHaveAttribute("href", "/activity?job=job-9");
    expect(within(dialog).getByText("會被中斷的工作（1）")).toBeInTheDocument();
    expect(core.callsTo(`POST ${B}/change-plans`)).toHaveLength(0);

    await u.click(within(dialog).getByRole("button", { name: "產生計畫" }));
    const review = await screen.findByRole("dialog", { name: "重新開機 hazel-tw-01？確認計畫" });
    expect(core.callsTo(`POST ${B}/change-plans`)[0]!.body).toEqual({
      kind: "host.power",
      params: { nodeId: "tw-01", mode: "reboot" },
    });
    // Core's English check text is not shown; the screen says it in the page's language.
    expect(within(review).getByText("有工作還在這台主機上執行，會被中斷。")).toBeInTheDocument();
    expect(within(review).getByText("高風險")).toBeInTheDocument();
    // Known to be on this host: said as a fact, not as "may be".
    expect(
      within(review).getByText("HazelminX 伺服器也在這台主機上，主機回來之前整個平台都無法使用。"),
    ).toBeInTheDocument();
    expect(review.textContent).not.toContain("still at work");
    expect(core.callsTo(`POST ${B}/change-plans/plan_1/approve`)).toHaveLength(0);

    await u.click(within(review).getByRole("button", { name: "重新開機" }));
    const sent = await screen.findByRole("dialog", { name: "已送出重新開機：hazel-tw-01" });
    expect(core.callsTo(`POST ${B}/change-plans/plan_1/approve`)[0]!.body).toEqual({ digest: "sha256:abc" });
    const run = core.callsTo(`POST ${B}/change-plans/plan_1/execute`)[0]!.body as { digest: string; requestId: string };
    expect(run.digest).toBe("sha256:abc");
    expect(run.requestId).toMatch(/\S{8,}/);
    expect(within(sent).getByRole("link", { name: "查看這個工作" })).toHaveAttribute("href", "/activity?job=job-77");
  });

  it("an application name with hidden direction characters is marked in the sentence, not obeyed", async () => {
    const core = coreWith();
    const evil = "shop\u202egnp.<img src=x onerror=alert(1)>";
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({
      status: 200,
      body: { ...impact, applications: [{ unitId: "u1", composeProject: evil, revision: "r", deployedAt: NOW }] },
    }));
    const { dialog } = await openAction("hazel-tw-01", "重新開機");
    await waitFor(() => expect(factsOf(dialog)["會不會中斷"]).toContain("onerror"));
    expect(dialog.textContent).not.toContain("\u202e");
    expect(dialog.querySelector("img")).toBeNull();
  });

  it("powering off says it cannot be switched on from here and offers a restart instead", async () => {
    const core = coreWith();
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({ status: 200, body: { ...impact, hostsPlatform: "no" } }));
    core.on(`POST ${B}/change-plans`, () => ({ status: 201, body: plan([]) }));
    const { u, dialog } = await openAction("hazel-tw-01", "關機");
    expect(within(dialog).getByText(/沒辦法從遠端把它打開/)).toBeInTheDocument();
    await waitFor(() => expect(factsOf(dialog)["會不會中斷"]).toContain("shop 會打不開，直到有人把主機開機。"));
    await u.click(within(dialog).getByRole("button", { name: "改成重新開機" }));
    const restart = await screen.findByRole("dialog", { name: "重新開機 hazel-tw-01？" });
    await u.click(await within(restart).findByRole("button", { name: "產生計畫" }));
    await waitFor(() =>
      expect(core.callsTo(`POST ${B}/change-plans`)[0]!.body).toEqual({
        kind: "host.power",
        params: { nodeId: "tw-01", mode: "reboot" },
      }),
    );
  });

  it("does not let a plan be made when what stops cannot be read", async () => {
    const core = coreWith();
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({
      status: 500,
      body: { code: "INTERNAL", message: "boom", traceId: "t", retryable: true },
    }));
    const { dialog } = await openAction("hazel-tw-01", "關機");
    expect(await within(dialog).findByText("讀不到這台主機上的工作與應用，不能繼續。請稍後再試。")).toBeInTheDocument();
    expect(factsOf(dialog)["會不會中斷"]).toBe("不知道，讀不到這台主機上的工作與應用。");
    expect(within(dialog).getByRole("button", { name: "產生計畫" })).toBeDisabled();
    expect(core.callsTo(`POST ${B}/change-plans`)).toHaveLength(0);
  });

  it("cannot run a plan with a failed check, and says which", async () => {
    const core = coreWith();
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({
      status: 200,
      body: { ...impact, hostsPlatform: "no", unfinishedJobs: [], applications: [] },
    }));
    core.on(`POST ${B}/change-plans`, () => ({
      status: 201,
      body: plan([{ id: "boot-id-known", status: "failed", detail: "the host has not reported which boot it is in" }]),
    }));
    const { u, dialog } = await openAction("hazel-tw-01", "重新開機");
    expect(await within(dialog).findAllByText("目前沒有工作在這台主機上執行。")).not.toHaveLength(0);
    expect(factsOf(dialog)["會不會中斷"]).toContain("這台主機上沒有部署應用。");
    await u.click(within(dialog).getByRole("button", { name: "產生計畫" }));
    const review = await screen.findByRole("dialog", { name: "重新開機 hazel-tw-01？確認計畫" });
    expect(within(review).getByText("有檢查沒通過，這個計畫不能執行。")).toBeInTheDocument();
    expect(within(review).getByText(/請先更新主機上的 Agent/)).toBeInTheDocument();
    expect(within(review).getByRole("button", { name: "重新開機" })).toBeDisabled();
  });

  it("points to the approvals list when this account may not approve the plan", async () => {
    const core = coreWith();
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({ status: 200, body: { ...impact, hostsPlatform: "no" } }));
    core.on(`POST ${B}/change-plans`, () => ({ status: 201, body: plan([]) }));
    core.on(`POST ${B}/change-plans/plan_1/approve`, () => ({
      status: 403,
      body: { code: "FORBIDDEN", message: "owner approval required", traceId: "t", retryable: false },
    }));
    const { u, dialog } = await openAction("hazel-tw-01", "重新開機");
    await u.click(await within(dialog).findByRole("button", { name: "產生計畫" }));
    const review = await screen.findByRole("dialog", { name: "重新開機 hazel-tw-01？確認計畫" });
    await u.click(within(review).getByRole("button", { name: "重新開機" }));
    expect(await within(review).findByRole("link", { name: "到「待批准」查看" })).toHaveAttribute(
      "href",
      "/activity/approvals",
    );
    expect(core.callsTo(`POST ${B}/change-plans/plan_1/execute`)).toHaveLength(0);
  });

  it("after a run that failed, the next press runs the approved plan again with the same request id", async () => {
    const core = coreWith();
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({ status: 200, body: { ...impact, hostsPlatform: "no" } }));
    core.on(`POST ${B}/change-plans`, () => ({ status: 201, body: plan([]) }));
    core.on(`POST ${B}/change-plans/plan_1/approve`, () => ({ status: 200, body: plan([]) }));
    let runs = 0;
    core.on(`POST ${B}/change-plans/plan_1/execute`, () =>
      ++runs === 1
        ? { status: 503, body: { code: "PLATFORM_DEGRADED", message: "try again", traceId: "t", retryable: true } }
        : { status: 202, body: { jobId: "job-78" } },
    );
    const { u, dialog } = await openAction("hazel-tw-01", "重新開機");
    await u.click(await within(dialog).findByRole("button", { name: "產生計畫" }));
    const review = await screen.findByRole("dialog", { name: "重新開機 hazel-tw-01？確認計畫" });
    await u.click(within(review).getByRole("button", { name: "重新開機" }));
    await within(review).findByRole("alert");
    await u.click(within(review).getByRole("button", { name: "重新開機" }));
    await screen.findByRole("dialog", { name: "已送出重新開機：hazel-tw-01" });
    expect(core.callsTo(`POST ${B}/change-plans/plan_1/approve`)).toHaveLength(1);
    const sent = core
      .callsTo(`POST ${B}/change-plans/plan_1/execute`)
      .map((c) => (c.body as { requestId: string }).requestId);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
  });

  it("opens a waiting plan from the approvals list on its host's page, for someone else to approve", async () => {
    const core = coreWith();
    const waiting = {
      plan: {
        ...plan([{ id: "unfinished-jobs", status: "warning" }]).plan,
        params: { nodeId: "tw-01", mode: "poweroff" },
      },
    };
    core.on(`GET ${B}/change-plans/plan_1`, () => ({ status: 200, body: waiting }));
    core.on(`POST ${B}/change-plans/plan_1/approve`, () => ({ status: 200, body: waiting }));
    core.on(`POST ${B}/change-plans/plan_1/execute`, () => ({ status: 202, body: { jobId: "job-80" } }));
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({ status: 200, body: impact }));
    const router = renderAt("/nodes/tw-01?power-plan=plan_1");
    const review = await screen.findByRole("dialog", { name: "關機 hazel-tw-01？確認計畫" });
    expect(within(review).getByText("有工作還在這台主機上執行，會被中斷。")).toBeInTheDocument();
    // The plan is already made: nothing new is asked of Core before the approval.
    expect(core.callsTo(`POST ${B}/change-plans`)).toHaveLength(0);
    // Whoever approves sees what is cut off, read now and not taken from the plan.
    await waitFor(() => expect(factsOf(review)["會不會中斷"]).toContain("shop 會打不開，直到有人把主機開機。"));
    const u = userEvent.setup();
    await u.click(within(review).getByRole("button", { name: "關機" }));
    const sent = await screen.findByRole("dialog", { name: "已送出關機：hazel-tw-01" });
    expect(core.callsTo(`POST ${B}/change-plans/plan_1/approve`)[0]!.body).toEqual({ digest: "sha256:abc" });
    await u.click(within(sent).getByRole("button", { name: "完成" }));
    expect(router.state.location.search).toBe("");
  });

  it("does not show another host's plan, or one that is no longer waiting, as this host's", async () => {
    const core = coreWith();
    core.on(`GET ${B}/change-plans/plan_1`, () => ({
      status: 200,
      body: { plan: { ...plan([]).plan, params: { nodeId: "jp-02", mode: "reboot" } } },
    }));
    core.on(`GET ${B}/change-plans/plan_2`, () => ({
      status: 200,
      body: {
        plan: { ...plan([]).plan, id: "plan_2", state: "executed", params: { nodeId: "tw-01", mode: "reboot" } },
      },
    }));
    for (const id of ["plan_1", "plan_2"]) {
      const { unmount } = renderAtWithHandle(`/nodes/tw-01?power-plan=${id}`);
      expect(
        await screen.findByText("網址裡的重新開機或關機計畫不是這台主機的，或已經處理完、過期了。"),
      ).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
      unmount();
    }
  });

  it("the whole flow can be done with the keyboard alone", async () => {
    const core = coreWith();
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({ status: 200, body: { ...impact, hostsPlatform: "no" } }));
    core.on(`POST ${B}/change-plans`, () => ({ status: 201, body: plan([]) }));
    core.on(`POST ${B}/change-plans/plan_1/approve`, () => ({ status: 200, body: plan([]) }));
    core.on(`POST ${B}/change-plans/plan_1/execute`, () => ({ status: 202, body: { jobId: "job-81" } }));
    renderAt("/nodes");
    const u = userEvent.setup();
    /** Presses Tab until `el` has the focus; fails if the keyboard never gets there. */
    const tabTo = async (el: HTMLElement) => {
      for (let i = 0; i < 60 && document.activeElement !== el; i++) await u.tab();
      expect(el).toHaveFocus();
    };
    /** A dialog moves the focus into itself a frame after it appears; a person cannot press Tab sooner. */
    const focusIn = (dialog: HTMLElement) => waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const trigger = await screen.findByRole("button", { name: "hazel-tw-01 的更多操作" });
    await tabTo(trigger);
    await u.keyboard("{Enter}");
    const item = await screen.findByRole("menuitem", { name: "重新開機" });
    for (let i = 0; i < 12 && document.activeElement !== item; i++) await u.keyboard("{ArrowDown}");
    expect(item).toHaveFocus();
    await u.keyboard("{Enter}");

    const first = await screen.findByRole("dialog", { name: "重新開機 hazel-tw-01？" });
    // The dialog takes the focus, so the next keys act inside it and not on the page behind.
    await focusIn(first);
    await tabTo(await within(first).findByRole("button", { name: "產生計畫" }));
    await u.keyboard("{Enter}");
    const review = await screen.findByRole("dialog", { name: "重新開機 hazel-tw-01？確認計畫" });
    // Enter on the button that made the plan must not carry over to the one that runs it.
    expect(core.callsTo(`POST ${B}/change-plans/plan_1/approve`)).toHaveLength(0);
    await focusIn(review);
    await tabTo(within(review).getByRole("button", { name: "重新開機" }));
    await u.keyboard("{Enter}");
    const sent = await screen.findByRole("dialog", { name: "已送出重新開機：hazel-tw-01" });
    await focusIn(sent);
    await tabTo(within(sent).getByRole("link", { name: "查看這個工作" }));
    expect(core.callsTo(`POST ${B}/change-plans/plan_1/execute`)).toHaveLength(1);
  });

  it("Esc closes the first screen without asking anything of Core", async () => {
    const core = coreWith();
    core.on(`GET ${B}/nodes/tw-01/power-impact`, () => ({ status: 200, body: impact }));
    const { u, dialog } = await openAction("hazel-tw-01", "關機");
    await within(dialog).findByText("會被中斷的工作（1）");
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(core.callsTo(`POST ${B}/change-plans`)).toHaveLength(0);
  });

  it("shows the last restart asked through the platform and how it ended, to accounts that may read jobs", async () => {
    const core = coreWith();
    core.on(`GET ${B}/jobs`, () => ({
      status: 200,
      body: {
        items: [
          {
            id: "job-90",
            kind: "host.power",
            state: "succeeded",
            params: { nodeId: "tw-01", mode: "reboot" },
            createdAt: "2026-11-12T03:00:00Z",
            finishedAt: "2026-11-12T03:01:10Z",
          },
        ],
        page: { limit: 50, hasMore: false },
      },
    }));
    renderAt("/nodes/tw-01/settings");
    const panel = (await screen.findByRole("heading", { level: 2, name: "重新開機與關機" })).closest("section")!;
    expect(within(panel).getByText("重新開機")).toBeInTheDocument();
    expect(within(panel).getByText("完成")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "查看核對結果" })).toHaveAttribute("href", "/activity?job=job-90");
    const asked = core.callsTo(`GET ${B}/jobs`).find((c) => c.query.get("kind") === "host.power")!.query;
    expect(asked.get("node")).toBe(tw.fingerprint);
  });

  it("says so when the host was never restarted through the platform, and shows no panel without the right to read jobs", async () => {
    const core = coreWith();
    core.on(`GET ${B}/jobs`, () => ({ status: 200, body: { items: [], page: { limit: 50, hasMore: false } } }));
    const first = renderAtWithHandle("/nodes/tw-01/settings");
    expect(await screen.findByText("還沒有從平台讓這台主機重新開機或關機過。")).toBeInTheDocument();
    first.unmount();

    const limited = coreWith([tw], "host_operator");
    renderAt("/nodes/tw-01/settings");
    await screen.findByRole("heading", { level: 2, name: "維護" });
    expect(screen.queryByRole("heading", { level: 2, name: "重新開機與關機" })).toBeNull();
    expect(limited.callsTo(`GET ${B}/jobs`)).toHaveLength(0);
  });

  it("offers the two actions to a host operator, and to nobody for a host that is not connected", async () => {
    coreWith([tw, jp], "host_operator");
    renderAt("/nodes");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "hazel-tw-01 的更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "重新開機" })).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "關機" })).not.toHaveAttribute("aria-disabled", "true");
    // The registration actions need nodes:write, which this role does not have.
    expect(screen.getByRole("menuitem", { name: "撤銷" })).toHaveAttribute("aria-disabled", "true");
    await u.keyboard("{Escape}");
    await u.click(await screen.findByRole("button", { name: "hazel-jp-02 的更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "重新開機" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("主機離線，重新開機與關機的要求送不到")).toBeInTheDocument();
  });

  it("locks the two actions with the reason for an account without host:write", async () => {
    coreWith([tw], "auditor");
    renderAt("/nodes");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "hazel-tw-01 的更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "重新開機" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("重新開機與關機需要這台主機的 host:write 權限")).toBeInTheDocument();
  });
});
