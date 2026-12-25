import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../../app/App";
import { routes } from "../../app/routes";
import { initI18n } from "../../i18n";
import { planHref } from "../../jobs/paths";
import { fakeCore } from "../../test/fakeCore";
import { list, node, NOW, ROLES } from "../fixtures";
import type { Account, Process } from "./api";
import { passwordProblem, processLock, sudoChoice, validFullName, validNewName, viewOf } from "./model";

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
const N = `${B}/nodes/tw-01`;
const PLANS = `POST ${B}/change-plans`;
const BOOT = "11111111-2222-3333-4444-555555555555";

const proc = (pid: number, name: string, over: Record<string, unknown> = {}) =>
  ({
    process: { pid, startTicks: pid * 10, bootId: BOOT },
    parentPid: 1,
    name,
    uid: 1000,
    user: "shop",
    startedAt: NOW,
    cpuPercent: 1,
    memoryBytes: 1024 * 1024,
    state: "S",
    nice: 0,
    threads: 1,
    unit: null,
    containerId: null,
    protection: null,
    ...over,
  }) as unknown as Process;
const account = (name: string, uid: number, over: Record<string, unknown> = {}) =>
  ({
    name,
    uid,
    gid: uid,
    fullName: "",
    groups: [name],
    home: `/home/${name}`,
    shell: "/bin/bash",
    loginShell: true,
    password: "set",
    expired: false,
    sshKeys: 0,
    sudo: [],
    reachesRoot: false,
    lastLogin: null,
    protection: null,
    ...over,
  }) as unknown as Account;
const RULE = { file: "/etc/sudoers", all: true, noPassword: false };

const PROCESSES = [
  proc(10, "node server.js", { cpuPercent: 38, unit: "shop.service" }),
  proc(11, "postgres", { cpuPercent: 9, memoryBytes: 3e9, user: "postgres", nice: 5 }),
  proc(1, "systemd", { protection: "init", user: "root" }),
  proc(12, "newborn", { cpuPercent: null, user: null, uid: null }),
];
const ACCOUNTS = [
  account("root", 0, { protection: "root", sudo: [RULE] }),
  account("tim", 1000, { sudo: [RULE], groups: ["tim", "sudo"], lastLogin: NOW }),
  account("deploy", 1001),
  account("old", 1002, { expired: true, password: "locked" }),
  account("www-data", 33, { protection: "system", loginShell: false }),
];
const GROUPS = [
  { name: "sudo", gid: 27, members: ["tim"], givesRoot: true },
  { name: "deploy", gid: 1001, members: [], givesRoot: false },
  { name: "video", gid: 44, members: [], givesRoot: false },
];

const plan = (kind: string, over: Record<string, unknown> = {}) => ({
  id: "p1",
  digest: "sha256:1",
  kind,
  state: "awaiting_approval",
  params: { nodeId: "tw-01" },
  approval: { required: true, ownerRequired: false, autoApproved: false, action: "host:write" },
  affected: [],
  checks: [],
  changes: [],
  ...over,
});

function core(role = "owner") {
  const tw = node({ id: "tw-01", name: "hazel-tw-01" });
  return fakeCore({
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
    [`GET ${B}/roles`]: { status: 200, body: ROLES },
    [`GET ${B}/nodes`]: { status: 200, body: list([tw]) },
    [`GET ${N}`]: { status: 200, body: { node: tw } },
    [`GET ${N}/processes`]: {
      status: 200,
      body: { report: { collectedAt: NOW, processes: PROCESSES, skipped: 3, kernelThreads: 80 }, error: null },
    },
    [`GET ${N}/accounts`]: {
      status: 200,
      body: {
        report: {
          collectedAt: NOW,
          accounts: ACCOUNTS,
          groups: GROUPS,
          shells: ["/bin/sh", "/bin/bash"],
          sudoUnavailable: null,
          lastLoginUnavailable: null,
        },
        error: null,
      },
    },
    [`POST ${N}/accounts/deploy/password-drafts`]: { status: 201, body: { draft: "d1" } },
    [`POST ${B}/change-plans/p1/approve`]: { status: 200, body: { plan: {} } },
    [`POST ${B}/change-plans/p1/execute`]: { status: 202, body: { jobId: "job-1" } },
    [`POST ${B}/change-plans/p1/withdraw`]: { status: 200, body: { plan: {} } },
  });
}
type Core = ReturnType<typeof fakeCore>;

function open(view: "processes" | "accounts", search = "") {
  const router = createMemoryRouter(routes, { initialEntries: [`/nodes/tw-01/system/${view}${search}`] });
  render(
    <AppProviders status={{}}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return userEvent.setup();
}
const menu = async (u: ReturnType<typeof userEvent.setup>, name: string) =>
  u.click(await screen.findByRole("button", { name: `${name} 的更多操作` }));
const choose = async (u: ReturnType<typeof userEvent.setup>, name: string, action: string) => {
  await menu(u, name);
  await u.click(await screen.findByRole("menuitem", { name: action }));
};
const names = async () =>
  within(await screen.findByRole("table"))
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.querySelector(".hx-admin-name")!.textContent);
const planned = (c: Core) => c.callsTo(PLANS).map((x) => x.body as { kind: string; params: Record<string, unknown> });
const count = (c: Core, what: string) => c.callsTo(`POST ${B}/change-plans/p1/${what}`).length;
const FACTS = ["會改什麼", "會不會中斷", "不受影響", "反悔的話"];
const facts = (d: HTMLElement) => [...d.querySelectorAll(".hx-facts dt")].map((x) => x.textContent);

describe("rules", () => {
  it("follows what the host accepts for names and passwords", () => {
    expect(["deploy", "a_b-1", "_x"].every(validNewName)).toBe(true);
    expect(["", "Deploy", "1a", "a b", "a.b", "hazelminx-x", "a".repeat(33)].some(validNewName)).toBe(false);
    expect(validFullName("王小明")).toBe(true);
    expect(["a:b", "a,b", "a\nb", "x".repeat(101)].some(validFullName)).toBe(false);
    expect([passwordProblem("1234567"), passwordProblem("12345678"), passwordProblem("密碼密碼密碼密碼")]).toEqual([
      "short",
      null,
      null,
    ]);
    expect(passwordProblem("abcdefgh\n")).toBe("control");
    expect(passwordProblem("密".repeat(171))).toBe("long");
  });

  it("offers to take back only sudo that HazelminX can have given", () => {
    const own = { file: "/etc/sudoers.d/90-hazelminx-a", all: true, noPassword: false };
    expect(sudoChoice(account("a", 1, { sudo: [] }))).toEqual({ allow: true });
    expect(sudoChoice(account("a", 1, { sudo: [RULE, own] }))).toEqual({ allow: false });
    expect(sudoChoice(account("a", 1, { sudo: [{ ...RULE, file: null }] }))).toEqual({ allow: false });
    expect(sudoChoice(account("a", 1, { sudo: [RULE] })).why).toBe("sudoElsewhere");
    expect(sudoChoice(account("a", 1, { sudo: null })).why).toBe("sudoUnknown");
    expect(ACCOUNTS.map(viewOf)).toEqual(["people", "people", "people", "people", "system"]);
    expect(processLock(proc(5, "x", { state: "Z" }))).toBe("ended");
  });

  it("leads from the approvals list to the view that reviews the plan", () => {
    expect(planHref(plan("host.process") as never)).toBe("/nodes/tw-01/system/processes?process-plan=p1");
    expect(planHref(plan("host.account") as never)).toBe("/nodes/tw-01/system/accounts?account-plan=p1");
  });
});

describe("processes (SYS-006)", () => {
  it("sorts, searches, and says how much is shown and when it was read", async () => {
    core();
    const u = open("processes");
    expect(await names()).toEqual(["node server.js", "postgres", "systemd", "newborn"]);
    expect(screen.getByText(/顯示 4 個，共 4 個。讀取時間/)).toBeInTheDocument();
    expect(screen.getByText("程序太多，還有 3 個沒列出來")).toBeInTheDocument();
    expect(screen.getByText("另有 80 個核心執行緒，不列出")).toBeInTheDocument();
    expect(screen.getByText("還沒量到")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "記憶體多的在前" }));
    expect((await names())[0]).toBe("postgres");
    await u.type(screen.getByLabelText("搜尋程序"), "shop.serv");
    expect(await names()).toEqual(["node server.js"]);
  });

  it("keeps what cannot be done in the menu, with the reason", async () => {
    core();
    const u = open("processes");
    await menu(u, "systemd (PID 1)");
    for (const name of ["調整優先順序", "結束程序", "強制結束"])
      expect(await screen.findByRole("menuitem", { name })).toHaveAccessibleDescription("主機要靠這個程序運作，不能動");
  });

  it("ends the process that was listed, only after its plan was seen", async () => {
    const c = core("host_operator");
    c.on(PLANS, {
      status: 201,
      body: {
        plan: plan("host.process", {
          changes: [{ path: "process", op: "change", before: "node server.js", after: "terminate" }],
          affected: [{ name: "shop.service" }],
          checks: [{ id: "service-restarts-it", status: "warning", evidence: ["shop.service"] }],
        }),
      },
    });
    const u = open("processes");
    await choose(u, "node server.js (PID 10)", "結束程序");
    const d = await screen.findByRole("dialog", { name: "結束 node server.js (PID 10)？" });
    expect(await within(d).findByText(/服務可能會再啟動它/)).toBeInTheDocument();
    expect(facts(d)).toEqual(FACTS);
    expect(planned(c)).toEqual([
      {
        kind: "host.process",
        params: { nodeId: "tw-01", pid: 10, startTicks: 100, bootId: BOOT, verb: "terminate" },
      },
    ]);
    expect(count(c, "execute")).toBe(0);
    await u.click(within(d).getByRole("button", { name: "結束程序" }));
    const sent = await screen.findByRole("dialog", { name: "已送出：結束程序" });
    expect(within(sent).getByRole("link", { name: "查看這個工作" })).toHaveAttribute("href", "/activity?job=job-1");
    await u.click(within(sent).getByRole("button", { name: "完成" }));
    expect([count(c, "approve"), count(c, "execute"), count(c, "withdraw")]).toEqual([1, 1, 0]);
  });

  it("offers to ask the process first, with a plan of its own", async () => {
    const c = core();
    let made = 0;
    c.on(PLANS, (call) => ({
      status: 201,
      body: { plan: plan("host.process", { id: `p${++made}`, params: (call.body as { params: object }).params }) },
    }));
    c.on(`POST ${B}/change-plans/p2/approve`, {
      status: 200,
      body: { plan: plan("host.process", { id: "p2", state: "approved" }) },
    });
    c.on(`POST ${B}/change-plans/p2/execute`, { status: 202, body: { jobId: "job-2" } });
    const u = open("processes");
    await choose(u, "postgres (PID 11)", "強制結束");
    const kill = await screen.findByRole("dialog", { name: "強制結束 postgres (PID 11)？" });
    await u.click(await within(kill).findByRole("button", { name: "先請它自己結束" }));
    const end = await screen.findByRole("dialog", { name: "結束 postgres (PID 11)？" });
    await waitFor(() =>
      expect(planned(c).map((p) => (p.params as { verb: string }).verb)).toEqual(["kill", "terminate"]),
    );
    expect(within(end).queryByRole("button", { name: "先請它自己結束" })).toBeNull();
    // The plan to force it is taken back, and the one that runs is the new one.
    await waitFor(() => expect(count(c, "withdraw")).toBe(1));
    await u.click(await within(end).findByRole("button", { name: "結束程序" }));
    await screen.findByRole("dialog", { name: "已送出：結束程序" });
    const ran = c.calls.filter((x) => /change-plans\/p\d/.test(x.path)).map((x) => x.path.split("change-plans/")[1]);
    expect(ran).toEqual(["p1/withdraw", "p2/approve", "p2/execute"]);
  });

  it("blocks a failed plan, and takes back a plan that is closed", async () => {
    const c = core();
    c.on(PLANS, {
      status: 201,
      body: { plan: plan("host.process", { checks: [{ id: "process-there", status: "failed", detail: "gone" }] }) },
    });
    const u = open("processes");
    await choose(u, "postgres (PID 11)", "強制結束");
    const d = await screen.findByRole("dialog");
    expect(await within(d).findByText(/編號已經給了別的程序/)).toBeInTheDocument();
    expect(within(d).getByRole("button", { name: "強制結束" })).toBeDisabled();
    await u.click(within(d).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(count(c, "withdraw")).toBe(1));
    expect(count(c, "execute")).toBe(0);
  });

  it("asks for a priority the host accepts before it makes a plan, and going back takes the plan back", async () => {
    const c = core();
    c.on(PLANS, {
      status: 201,
      body: {
        plan: plan("host.process", {
          state: "approved",
          changes: [{ path: "nice", op: "change", before: 5, after: 19 }],
        }),
      },
    });
    const u = open("processes");
    await choose(u, "postgres (PID 11)", "調整優先順序");
    const d = await screen.findByRole("dialog");
    const box = within(d).getByRole("spinbutton");
    const next = within(d).getByRole("button", { name: "下一步" });
    expect(next).toBeDisabled();
    await u.clear(box);
    await u.type(box, "20");
    expect(next).toBeDisabled();
    await u.clear(box);
    await u.type(box, "19{Enter}");
    expect(await within(d).findByText("postgres (PID 11) 的優先順序從 5 改成 19")).toBeInTheDocument();
    expect(planned(c)[0]!.params).toMatchObject({ verb: "priority", nice: 19 });
    await u.click(within(d).getByRole("button", { name: "回去改" }));
    expect(within(d).getByRole("spinbutton")).toHaveValue(19);
    await waitFor(() => expect(count(c, "withdraw")).toBe(1));
  });
});

describe("accounts (SYS-007)", () => {
  const change = (over: Record<string, unknown> = {}) => ({
    status: 201,
    body: { plan: plan("host.account", over) },
  });

  it("shows who can log in and who can use sudo, with system accounts apart", async () => {
    core();
    const u = open("accounts");
    expect(await names()).toEqual(["deploy", "old", "root", "tim"]);
    const row = (name: string) => screen.getByText(name, { selector: ".hx-admin-name *" }).closest("tr")!;
    expect(within(row("tim")).getByText("可以")).toBeInTheDocument();
    expect(within(row("deploy")).getByText("不行")).toBeInTheDocument();
    expect(within(row("old")).getByText("已停用")).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "系統帳號 1" }));
    expect(await names()).toEqual(["www-data"]);
    await menu(u, "www-data");
    expect(await screen.findByRole("menuitem", { name: "刪除" })).toHaveAccessibleDescription(
      "系統或服務要用這個帳號，不能動",
    );
  });

  it("changes only root's password, and says why the rest is locked", async () => {
    core();
    const u = open("accounts");
    await menu(u, "root");
    expect(await screen.findByRole("menuitem", { name: "換密碼" })).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "刪除" })).toHaveAccessibleDescription("root 只能換密碼");
  });

  it("sends a new password only to the draft, never in the plan", async () => {
    const c = core();
    c.on(PLANS, change({ changes: [{ path: "password", op: "change", before: "set", after: "a new one" }] }));
    const u = open("accounts");
    await choose(u, "deploy", "換密碼");
    const d = await screen.findByRole("dialog", { name: "換掉 deploy 的密碼？" });
    const next = within(d).getByRole("button", { name: "下一步" });
    await u.type(within(d).getByLabelText(/新密碼/), "correct horse");
    await u.type(within(d).getByLabelText("再輸入一次"), "correct hors");
    expect(next).toBeDisabled();
    await u.type(within(d).getByLabelText("再輸入一次"), "e");
    await u.click(next);
    await u.click(await within(d).findByRole("button", { name: "換密碼" }));
    await screen.findByRole("dialog", { name: "已送出：換密碼" });
    expect(c.callsTo(`POST ${N}/accounts/deploy/password-drafts`)[0]!.body).toEqual({
      uid: 1001,
      password: "correct horse",
    });
    expect(planned(c)[0]!.params).toEqual({
      nodeId: "tw-01",
      verb: "password",
      name: "deploy",
      uid: 1001,
      draft: "d1",
    });
    const others = c.calls.filter((x) => !x.path.endsWith("password-drafts"));
    expect(JSON.stringify(others)).not.toContain("correct horse");
  });

  it("deletes only after the name was typed, and offers to disable instead", async () => {
    const c = core();
    c.on(PLANS, (call) =>
      change({
        params: (call.body as { params: object }).params,
        affected: [{ name: "shop.service" }],
        checks: [
          { id: "services-use-it", status: "warning", evidence: ["shop.service"] },
          { id: "way-in", status: "pass" },
        ],
      }),
    );
    const u = open("accounts");
    await choose(u, "deploy", "刪除");
    const d = await screen.findByRole("dialog", { name: "刪除 deploy？" });
    await u.click(within(d).getByRole("checkbox", { name: "連同家目錄一起刪除" }));
    await u.click(within(d).getByRole("button", { name: "下一步" }));
    expect(await within(d).findByText(/刪掉之後無法啟動/)).toBeInTheDocument();
    expect(planned(c)[0]!.params).toMatchObject({ verb: "delete", uid: 1001, home: "/home/deploy" });
    const go = within(d).getByRole("button", { name: "刪除" });
    expect(go).toBeDisabled();
    await u.type(within(d).getByLabelText("輸入 deploy 確認"), "deploy");
    expect(go).toBeEnabled();
    await u.click(within(d).getByRole("button", { name: "改成停用" }));
    expect(await screen.findByRole("dialog", { name: "停用 deploy？" })).toBeInTheDocument();
    await waitFor(() => expect(planned(c)[1]!.params).toMatchObject({ verb: "disable", uid: 1001 }));
    expect(count(c, "execute")).toBe(0);
    expect(count(c, "withdraw")).toBe(1);
  });

  it("adds an account with its groups, and says it cannot log in yet", async () => {
    const c = core();
    c.on(PLANS, change({ params: { shell: "/bin/bash" }, changes: [{ path: "groups", op: "add", after: "video" }] }));
    const u = open("accounts");
    await u.click(await screen.findByRole("button", { name: "新增使用者" }));
    const d = await screen.findByRole("dialog", { name: "新增使用者" });
    await u.type(within(d).getByLabelText(/^帳號/), "Bad");
    expect(within(d).getByRole("button", { name: "下一步" })).toBeDisabled();
    await u.clear(within(d).getByLabelText(/^帳號/));
    await u.type(within(d).getByLabelText(/^帳號/), "ci");
    expect(within(d).getByRole("checkbox", { name: "sudo（等於最高權限）" })).toBeInTheDocument();
    await u.click(within(d).getByRole("checkbox", { name: "video" }));
    await u.click(within(d).getByRole("button", { name: "下一步" }));
    await u.click(await within(d).findByRole("button", { name: "新增使用者" }));
    expect(await screen.findByText(/請用「換密碼」設定密碼/)).toBeInTheDocument();
    expect(planned(c)[0]!.params).toEqual({
      nodeId: "tw-01",
      verb: "create",
      name: "ci",
      shell: "/bin/bash",
      groups: ["video"],
    });
  });

  it("leaves a plan that gives root for an owner, and an owner can review it from the address", async () => {
    const root = {
      params: { nodeId: "tw-01", verb: "groups", name: "deploy", uid: 1001, add: ["sudo"] },
      approval: { required: true, ownerRequired: true, autoApproved: false, action: "host:write" },
      changes: [{ path: "groups", op: "add", after: "sudo" }],
      checks: [{ id: "gives-root", status: "high_risk", evidence: ["sudo"] }],
    };
    const c = core("host_operator");
    c.on(PLANS, change(root));
    const u = open("accounts");
    await choose(u, "deploy", "改群組");
    const d = await screen.findByRole("dialog");
    expect(within(d).getByRole("checkbox", { name: /deploy（主要群組/ })).toHaveAttribute("aria-disabled", "true");
    await u.click(within(d).getByRole("checkbox", { name: "sudo（等於最高權限）" }));
    await u.click(within(d).getByRole("button", { name: "下一步" }));
    expect(await within(d).findByText(/要由擁有者批准/)).toBeInTheDocument();
    await u.click(within(d).getByRole("button", { name: "完成" }));
    expect([count(c, "execute"), count(c, "withdraw")]).toEqual([0, 0]);
  });

  it("runs a plan from the approvals list for an owner, and does not withdraw it on close", async () => {
    const c = core();
    c.on(`GET ${B}/change-plans/p1`, {
      status: 200,
      body: {
        plan: plan("host.account", {
          params: { nodeId: "tw-01", verb: "sudo", name: "deploy", uid: 1001, allow: true },
          approval: { required: true, ownerRequired: true, autoApproved: false, action: "host:write" },
        }),
      },
    });
    const u = open("accounts", "?account-plan=p1");
    const d = await screen.findByRole("dialog", { name: "允許 deploy 使用 sudo？" });
    await u.click(within(d).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect([count(c, "execute"), count(c, "withdraw")]).toEqual([0, 0]);
  });

  it("does not ask the host for an account that may not read it", async () => {
    const c = core("auditor");
    open("accounts");
    expect(await screen.findByText(/需要這台主機的 host:read/)).toBeInTheDocument();
    expect(c.callsTo(`GET ${N}/accounts`)).toHaveLength(0);
  });
});
