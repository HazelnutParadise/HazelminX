import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../app/App";
import { routes } from "../app/routes";
import { initI18n } from "../i18n";
import { list, node, NOW, ROLES } from "../nodes/fixtures";
import { apiError, fakeCore, type FakeCall } from "../test/fakeCore";
import type { PackageUpdate, Plan } from "./api";
import { advise, groupUpdates, makePlans, validQuery } from "./model";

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
afterEach(() => vi.unstubAllGlobals());

const B = "/management/v1";
const WINDOW = { days: [0, 1, 2, 3, 4, 5, 6], start: "03:00", end: "05:00", timeZone: "Asia/Taipei" };
const update = (name: string, over: Partial<PackageUpdate> = {}): PackageUpdate => ({
  name,
  current: "1.0",
  candidate: "1.1",
  security: false,
  reboot: false,
  sources: [],
  ...over,
});
const openssl = update("openssl", { security: true });
const kernel = update("linux-image", { security: true, reboot: true });
const jq = update("jq");

const tw = node({ id: "tw-01", name: "hazel-tw-01", maintenanceWindow: WINDOW });
const db = node({ id: "db-01", name: "hazel-db-01" });
const gone = node({
  id: "gone",
  name: "hazel-gone",
  connection: { ...node({ id: "x" }).connection, state: "offline" },
});

/** What a plan of `names` answers: every package named, plus what the host adds. */
const planOf = (id: string, params: Record<string, unknown>, names: string[], over: Partial<Plan> = {}) => ({
  id,
  digest: `sha256:${id}`,
  kind: "host.packages",
  state: "awaiting_approval",
  params,
  approval: { required: true, ownerRequired: false, autoApproved: false, action: "host:write" },
  affected: [],
  checks: [],
  changes: names.map((path) => ({ path, op: "change", before: "1.0", after: "1.1" })),
  schedule: params.when === "window" ? { notBefore: NOW, deadline: NOW } : null,
  ...over,
});

type Params = { nodeId: string; when?: string; change: { op: string; names?: string[] } };
function core({
  role = "owner",
  nodes = [tw],
  updates = {},
  plan = (id: string, p: Params) => planOf(id, p, p.change.names ?? ["openssl", "linux-image"]),
}: {
  role?: string;
  nodes?: ReturnType<typeof node>[];
  updates?: Record<string, PackageUpdate[]>;
  plan?: (id: string, p: Params) => unknown;
} = {}) {
  let made = 0;
  const c = fakeCore({
    [`GET ${B}/auth/session`]: {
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
    },
    [`GET ${B}/roles`]: {
      status: 200,
      body: { roles: [...ROLES.roles, { role: "reader", actions: ["nodes:read", "host:read"] }] },
    },
    [`GET ${B}/nodes`]: { status: 200, body: list(nodes) },
    [`POST ${B}/change-plans`]: (call: FakeCall) => {
      const id = `p${++made}`;
      for (const [verb, reply] of [
        ["approve", { status: 200, body: { plan: {} } }],
        ["execute", { status: 202, body: { jobId: `job-${id}` } }],
        ["withdraw", { status: 200, body: { plan: {} } }],
      ] as const)
        c.on(`POST ${B}/change-plans/${id}/${verb}`, reply);
      return { status: 201, body: { plan: plan(id, (call.body as { params: Params }).params) } };
    },
  });
  for (const n of nodes) {
    c.on(`GET ${B}/nodes/${n.id}`, { status: 200, body: { node: n } });
    c.on(`GET ${B}/nodes/${n.id}/packages/updates`, {
      status: 200,
      body: {
        report: { collectedAt: NOW, manager: "apt", listsRefreshedAt: NOW, updates: updates[n.id] ?? [] },
        error: null,
      },
    });
  }
  return c;
}

function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders status={{}}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}
const planned = (c: ReturnType<typeof fakeCore>) =>
  c.callsTo(`POST ${B}/change-plans`).map((x) => (x.body as { params: Params }).params);
const posted = (c: ReturnType<typeof fakeCore>, verb: string) =>
  c.calls.filter((x) => x.method === "POST" && x.path.endsWith(`/${verb}`)).map((x) => x.path.split("/").at(-2));
const row = async (text: string) => (await screen.findByText(text)).closest("tr")!;
const choose = async (u: ReturnType<typeof userEvent.setup>, name: string, action: string) => {
  await u.click(await screen.findByRole("button", { name: `${name} 的更多操作` }));
  await u.click(await screen.findByRole("menuitem", { name: action }));
};

describe("what is worked out from the hosts' answers", () => {
  it("makes one row of the same update on several hosts, security first", () => {
    const groups = groupUpdates([
      { node: tw, updates: [jq, openssl] },
      { node: db, updates: [openssl, update("jq", { candidate: "1.2" })] },
    ]);
    expect(groups.map((g) => [g.name, g.candidate, g.nodes.map((n) => n.id)])).toEqual([
      ["openssl", "1.1", ["tw-01", "db-01"]],
      ["jq", "1.1", ["tw-01"]],
      ["jq", "1.2", ["db-01"]],
    ]);
  });

  it("puts off only what needs a restart, and holds it back on a host without a window", () => {
    expect(advise({ node: tw, updates: [openssl, kernel, jq] })).toEqual({
      work: { node: tw, now: { op: "upgrade", names: ["openssl"] }, later: ["linux-image"] },
      held: [],
    });
    expect(advise({ node: db, updates: [openssl, kernel] })).toEqual({
      work: { node: db, now: { op: "upgrade", names: ["openssl"] }, later: [] },
      held: ["linux-image"],
    });
    expect(advise({ node: db, updates: [kernel] }).work).toBeNull();
  });

  it("lets everything wait when the part for now would bring in what was put off", async () => {
    const c = core({
      plan: (id, p) => planOf(id, p, p.when ? p.change.names! : [...p.change.names!, "linux-image"]),
    });
    const plans = await makePlans({ node: tw, now: { op: "upgrade", names: ["openssl"] }, later: ["linux-image"] });
    expect(plans.map((p) => p.id)).toEqual(["p3"]);
    expect(planned(c)[2]).toMatchObject({ when: "window", change: { names: ["linux-image", "openssl"] } });
    expect(new Set(posted(c, "withdraw"))).toEqual(new Set(["p1", "p2"]));
  });

  it("accepts the search texts Core accepts", () => {
    for (const q of ["jq", "lib ssl", "g++"]) expect(validQuery(q)).toBe(true);
    for (const q of ["", "a", "-rf", "$(id)", "aa bb cc dd ee ff", "a".repeat(65)]) expect(validQuery(q)).toBe(false);
  });
});

describe("更新", () => {
  it("lists every host's updates, tells security and restarts apart, and names the host left out", async () => {
    const c = core({ nodes: [tw, db, gone], updates: { "tw-01": [openssl, kernel, jq], "db-01": [openssl] } });
    open("/updates");
    const u = userEvent.setup();
    const ssl = await row("openssl");
    expect(within(ssl).getByText("安全")).toBeInTheDocument();
    await waitFor(() => expect(ssl).toHaveTextContent("hazel-tw-01、hazel-db-01"));
    expect(within(await row("linux-image")).getByText("要重開機")).toBeInTheDocument();
    expect(screen.getByText(/hazel-gone 沒有回應，先跳過。/)).toBeInTheDocument();
    expect(c.callsTo(`GET ${B}/nodes/gone/packages/updates`)).toHaveLength(0);
    await u.click(screen.getByRole("button", { name: "要重開機 1" }));
    expect(screen.queryByText("openssl")).not.toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "全部 3" }));
    await u.click(screen.getByRole("button", { name: "依主機看" }));
    expect(screen.getByRole("link", { name: "hazel-db-01" })).toHaveAttribute("href", "/nodes/db-01/system/packages");
  });

  it("follows the advice: now what needs no restart, the rest in the window, and says so before it runs", async () => {
    const c = core({ nodes: [tw, db], updates: { "tw-01": [openssl, kernel], "db-01": [openssl, kernel] } });
    open("/updates");
    const u = userEvent.setup();
    await waitFor(async () => expect(await row("openssl")).toHaveTextContent("hazel-db-01"));
    await u.click(screen.getByRole("button", { name: "照建議安裝" }));
    const dialog = await screen.findByRole("dialog", { name: "安裝 2 個安全更新？" });
    for (const q of ["會改什麼", "會不會中斷", "不受影響", "反悔的話"])
      expect(await within(dialog).findByText(q)).toBeInTheDocument();
    expect(dialog).toHaveTextContent(/hazel-db-01 先不裝：\s*linux-image/);
    expect(posted(c, "execute")).toEqual([]);
    await u.click(within(dialog).getByRole("button", { name: "照建議安裝" }));
    const sent = await screen.findByRole("dialog", { name: "已送出" });
    expect(within(sent).getAllByRole("link", { name: "查看這個工作" })).toHaveLength(3);
    expect(within(sent).getAllByRole("link", { name: "查看這個工作" })[0]).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/activity\?job=job-p\d$/),
    );
    expect(planned(c).map((p) => [p.nodeId, p.when ?? "now", p.change.names])).toEqual(
      expect.arrayContaining([
        ["tw-01", "window", ["linux-image"]],
        ["tw-01", "now", ["openssl"]],
        ["db-01", "now", ["openssl"]],
      ]),
    );
    expect(posted(c, "execute")).toHaveLength(3);
    await u.click(within(sent).getByRole("button", { name: "完成" }));
    expect(posted(c, "withdraw")).toEqual([]);
  });

  it("takes the plans back when the dialog is closed without running them", async () => {
    const c = core({ updates: { "tw-01": [openssl] } });
    open("/updates");
    const u = userEvent.setup();
    await choose(u, "openssl", "更新");
    const dialog = await screen.findByRole("dialog", { name: "更新 openssl？" });
    await within(dialog).findByText("會改什麼");
    await u.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(posted(c, "withdraw")).toEqual(["p1"]));
    expect(posted(c, "execute")).toEqual([]);
  });

  it("leaves a plan that waits for an owner in place when its dialog is closed", async () => {
    const c = core({
      role: "host_operator",
      updates: { "tw-01": [openssl] },
      plan: (id, p) =>
        planOf(id, p, ["openssl"], {
          state: "awaiting_approval",
          approval: { action: "host:write", required: true, ownerRequired: true, autoApproved: false },
        }),
    });
    open("/updates");
    const u = userEvent.setup();
    await choose(u, "openssl", "更新");
    const dialog = await screen.findByRole("dialog", { name: "更新 openssl？" });
    expect(await within(dialog).findByRole("link", { name: "到「待批准」查看" })).toBeInTheDocument();
    await u.click(within(dialog).getByRole("button", { name: "完成" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(posted(c, "withdraw")).toEqual([]);
    expect(posted(c, "approve")).toEqual([]);
  });

  it("offers a viewer the list and no change, with the reason", async () => {
    core({ role: "reader", updates: { "tw-01": [openssl] } });
    open("/updates");
    const u = userEvent.setup();
    await row("openssl");
    expect(screen.getByRole("button", { name: "照建議安裝" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "維護時段" })).toBeDisabled();
    await u.click(screen.getByRole("button", { name: "openssl 的更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "更新" })).toHaveAccessibleDescription(/host:write/);
  });

  it("sets the window of the host that is picked", async () => {
    const c = core({ nodes: [db], updates: { "db-01": [kernel] } });
    c.on(`PUT ${B}/nodes/db-01/maintenance-window`, { status: 200, body: { node: db } });
    open("/updates");
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "設定維護時段" }));
    const dialog = await screen.findByRole("dialog", { name: "維護時段" });
    await u.click(within(dialog).getByRole("button", { name: "週日" }));
    await u.click(within(dialog).getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(c.callsTo(`PUT ${B}/nodes/db-01/maintenance-window`)[0]!.body).toMatchObject({
      window: { days: [1, 2, 3, 4, 5, 6], start: "03:00", end: "05:00" },
    });
  });
});

describe("a host's 套件", () => {
  const P = "/nodes/tw-01/system/packages";

  it("searches, and installs what was found through a plan", async () => {
    const c = core();
    c.on(`GET ${B}/nodes/tw-01/packages/search`, {
      status: 200,
      body: {
        report: {
          collectedAt: NOW,
          manager: "apt",
          more: false,
          packages: [{ name: "htop", summary: "viewer\u202Eexe", installed: null, candidate: "3.4" }],
        },
        error: null,
      },
    });
    open(P);
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("搜尋套件"), "htop");
    const found = await row("htop");
    expect(within(found).getByText("沒有安裝")).toBeInTheDocument();
    expect(found.textContent).not.toContain("\u202E");
    expect(c.callsTo(`GET ${B}/nodes/tw-01/packages/search`).map((x) => x.query.get("q"))).toEqual(["htop"]);
    await choose(u, "htop", "安裝");
    const dialog = await screen.findByRole("dialog", { name: "安裝 htop？" });
    await within(dialog).findByText("會改什麼");
    await u.click(within(dialog).getByRole("button", { name: "安裝" }));
    await screen.findByRole("dialog", { name: "已送出" });
    expect(planned(c)).toEqual([{ nodeId: "tw-01", change: { op: "install", names: ["htop"] } }]);
  });

  it("cannot run what the host refuses, and says why", async () => {
    core({
      updates: { "tw-01": [jq] },
      plan: (id, p) =>
        planOf(id, p, [], {
          checks: [{ id: "allowed", status: "failed", title: "allowed", target: "x", detail: "dpkg is essential" }],
        } as never),
    });
    open(P);
    const u = userEvent.setup();
    await choose(u, "jq", "移除");
    const dialog = await screen.findByRole("dialog", { name: "移除 jq？" });
    await within(dialog).findByText("dpkg is essential");
    expect(within(dialog).getByRole("button", { name: "移除" })).toBeDisabled();
  });

  it("says why the host could not answer", async () => {
    const c = core();
    c.on(`GET ${B}/nodes/tw-01/packages/updates`, apiError(503, "NODE_UNREACHABLE"));
    open(P);
    expect(await screen.findByRole("button", { name: "再試一次" })).toBeInTheDocument();
  });

  const sources = {
    status: 200,
    body: {
      report: {
        collectedAt: NOW,
        manager: "apt",
        sources: [
          { name: "Debian", url: "http://deb.debian.org", file: "/etc/apt/a", trust: "verified", own: null },
          { name: "old", url: "http://x.test", file: "/etc/apt/b", trust: "check_off", own: null },
          {
            name: "o",
            url: "https://y.test",
            file: "/etc/apt/c",
            trust: "verified",
            own: { name: "docker", digest: "d" },
          },
        ],
      },
      error: null,
    },
  };

  it("lists the sources with their signatures, and removes only its own", async () => {
    const c = core();
    c.on(`GET ${B}/nodes/tw-01/packages/sources`, sources);
    open(`${P}?view=sources`);
    const u = userEvent.setup();
    expect(within(await row("old")).getByText("主機設定成不檢查")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Debian 的更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "移除" })).toHaveAccessibleDescription(/不是從 HazelminX 加的/);
    await u.keyboard("{Escape}");
    await choose(u, "docker", "移除");
    await screen.findByRole("dialog", { name: "移除來源 docker？" });
    await waitFor(() => expect(planned(c)).toEqual([{ nodeId: "tw-01", op: "remove", name: "docker" }]));
  });

  it("shows the key's fingerprint before a source is trusted, and takes the plan back on leaving", async () => {
    const print = "ABCD1234".repeat(5);
    const c = core({
      plan: (id, p) =>
        planOf(id, p as never, [], {
          kind: "host.package-source",
          changes: [
            { path: "address", op: "add", after: "https://y.test" },
            { path: "signing-key", op: "add", after: print },
          ],
        } as never),
    });
    c.on(`GET ${B}/nodes/tw-01/packages/sources`, sources);
    c.on(`POST ${B}/nodes/tw-01/packages/source-key`, {
      status: 200,
      body: { key: "ARMORED", keys: [{ fingerprint: print, users: ["Docker <a@b.test>"], expiresAt: null }] },
    });
    open(`${P}?view=sources`);
    const u = userEvent.setup();
    const add = await screen.findByRole("button", { name: "新增來源" });
    await waitFor(() => expect(add).toBeEnabled());
    await u.click(add);
    const form = await screen.findByRole("dialog", { name: "新增來源" });
    await u.type(within(form).getByLabelText("名稱"), "docker2");
    await u.type(within(form).getByLabelText("網址"), "https://y.test");
    await u.type(within(form).getByLabelText("發行版代號"), "stable");
    await u.type(within(form).getByLabelText("簽章金鑰"), "https://y.test/key.asc");
    await u.click(within(form).getByRole("button", { name: "檢查金鑰" }));
    const review = await screen.findByRole("dialog", { name: "信任來源 docker2？" });
    expect(within(review).getByText("ABCD 1234 ".repeat(5).trim())).toBeInTheDocument();
    expect(review).toHaveTextContent("沒有到期日");
    expect(c.callsTo(`POST ${B}/nodes/tw-01/packages/source-key`)[0]!.body).toEqual({ url: "https://y.test/key.asc" });
    expect(planned(c)[0]).toMatchObject({ op: "add", key: "ARMORED", suite: "stable", components: ["main"] });
    await u.click(within(review).getByRole("button", { name: "回去改" }));
    expect(await screen.findByLabelText("名稱")).toHaveValue("docker2");
    await waitFor(() => expect(posted(c, "withdraw")).toEqual(["p1"]));
    expect(posted(c, "execute")).toEqual([]);
  });

  it("opens the review a plan in the approvals list points at", async () => {
    const c = core();
    c.on(`GET ${B}/change-plans/p9`, {
      status: 200,
      body: { plan: planOf("p9", { nodeId: "tw-01", change: { op: "upgrade", names: ["jq"] } }, ["jq"]) },
    });
    open(`${P}?package-plan=p9`);
    const u = userEvent.setup();
    const dialog = await screen.findByRole("dialog", { name: "變更 hazel-tw-01 的套件？" });
    await u.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(posted(c, "withdraw")).toEqual([]);
  });
});
