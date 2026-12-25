import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../../app/App";
import { routes } from "../../app/routes";
import { initI18n } from "../../i18n";
import { apiError, fakeCore } from "../../test/fakeCore";
import { list, node, NOW, ROLES } from "../fixtures";
import type { HostUnit } from "./api";
import { bootKey, unitState, verbsOf } from "./model";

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
const U = `${B}/nodes/tw-01/units`;

function unit(name: string, over: Partial<HostUnit> = {}): HostUnit {
  return {
    name,
    description: `${name} description`,
    loadState: "loaded",
    activeState: "active",
    subState: "running",
    unitFileState: "enabled",
    canStart: true,
    canStop: true,
    canReload: false,
    nextRun: null as never,
    lastRun: null as never,
    triggers: [],
    triggeredBy: [],
    ...over,
  };
}
const nginx = unit("nginx.service", { canReload: true });
const postfix = unit("postfix.service", { activeState: "failed", subState: "failed" });
const bluetooth = unit("bluetooth.service", {
  activeState: "inactive",
  subState: "dead",
  unitFileState: "disabled",
});
const logrotate = unit("logrotate.timer", {
  subState: "waiting",
  nextRun: "Fri 2026-11-13 00:00:00 UTC",
  triggers: ["logrotate.service"],
});
const report = (units: HostUnit[], dependencies: unknown = null) => ({
  report: { collectedAt: NOW, units, skipped: 0, dependencies },
  error: null,
});
const deps = (over = {}) => ({
  fragmentPath: "/lib/systemd/system/nginx.service",
  dropInPaths: [],
  requires: [],
  wants: [],
  requiredBy: [],
  wantedBy: [],
  alsoStops: [],
  carriesPlatform: false,
  ...over,
});

function core(role = "owner", units = [nginx, postfix, bluetooth, logrotate], dependencies = deps()) {
  const tw = node({ id: "tw-01", name: "hazel-tw-01" });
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
    [`GET ${B}/roles`]: { status: 200, body: ROLES },
    [`GET ${B}/nodes`]: { status: 200, body: list([tw]) },
    [`GET ${B}/nodes/tw-01`]: { status: 200, body: { node: tw } },
    [`GET ${U}`]: { status: 200, body: report(units) },
    [`POST ${B}/change-plans/p1/approve`]: { status: 200, body: { plan: {} } },
    [`POST ${B}/change-plans/p1/execute`]: { status: 202, body: { jobId: "job-1" } },
    [`POST ${B}/change-plans/p1/withdraw`]: { status: 200, body: { plan: {} } },
  });
  for (const u of units) c.on(`GET ${U}/${u.name}`, { status: 200, body: report([u], dependencies) });
  return c;
}

function open(path = "/nodes/tw-01/system") {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders status={{}}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

const plan = (over: Record<string, unknown> = {}) => ({
  id: "p1",
  digest: "sha256:1",
  kind: "host.unit",
  state: "awaiting_approval",
  params: { nodeId: "tw-01", unit: "nginx.service", verb: "restart" },
  approval: { required: true, ownerRequired: false, autoApproved: false, action: "host:write" },
  affected: [],
  checks: [],
  changes: [],
  ...over,
});
const row = async (name: string) => (await screen.findByRole("button", { name })).closest("tr")!;
const choose = async (u: ReturnType<typeof userEvent.setup>, name: string, action: string) => {
  await u.click(await screen.findByRole("button", { name: `${name} 的更多操作` }));
  await u.click(await screen.findByRole("menuitem", { name: action }));
};
const executed = (c: ReturnType<typeof fakeCore>) => c.callsTo(`POST ${B}/change-plans/p1/execute`);

describe("what a unit offers", () => {
  it("keeps what the unit cannot do, with the reason, and leaves out what its state makes pointless", () => {
    expect(verbsOf(nginx)).toEqual([
      { verb: "restart", why: undefined },
      { verb: "reload", why: undefined },
      { verb: "stop", why: undefined },
      { verb: "disable" },
    ]);
    expect(verbsOf(bluetooth).map((v) => v.verb)).toEqual(["start", "enable"]);
    const locked = unit("x.service", { canStop: false, canReload: false, unitFileState: "static" });
    expect(Object.fromEntries(verbsOf(locked).map((v) => [v.verb, v.why]))).toEqual({
      restart: "cannotStop",
      reload: "cannotReload",
      stop: "cannotStop",
      enable: "noBoot",
    });
    const masked = unit("y.service", { activeState: "inactive", loadState: "masked", unitFileState: "masked" });
    expect(verbsOf(masked)).toEqual([
      { verb: "start", why: "masked" },
      { verb: "enable", why: "masked" },
    ]);
  });

  it("tells a finished one-shot and a waiting timer from a running service, and shows an unknown state as it is", () => {
    expect(unitState(unit("a.service", { subState: "exited" })).key).toBe("done");
    expect(unitState(logrotate).key).toBe("waiting");
    expect(unitState(unit("a.service", { activeState: "maintenance" }))).toEqual({ key: "maintenance", tone: "warn" });
    expect(bootKey(unit("a.service", { unitFileState: "enabled-runtime" }))).toBe("on");
    expect(bootKey(unit("a.service", { unitFileState: "" }))).toBe("none");
  });
});

describe("the list (SYS-004)", () => {
  it("puts failed units first, filters and searches, and says how many of how many it shows", async () => {
    core();
    const router = open();
    const u = userEvent.setup();
    const names = async () =>
      within(await screen.findByRole("table"))
        .getAllByRole("row")
        .slice(1)
        .map((r) => within(r).getAllByRole("button")[0]!.textContent);
    expect(await names()).toEqual(["postfix", "bluetooth", "logrotate.timer", "nginx"]);
    expect(within(await row("postfix")).getByText("失敗")).toBeInTheDocument();
    expect(within(await row("bluetooth")).getByText("不啟動")).toBeInTheDocument();
    expect(within(await row("logrotate.timer")).getByText(/下次 Fri 2026-11-13/)).toBeInTheDocument();

    await u.click(screen.getByRole("button", { name: "已停止 1" }));
    expect(await names()).toEqual(["bluetooth"]);
    expect(router.state.location.search).toBe("?state=stopped");
    await u.click(screen.getByRole("button", { name: "全部 4" }));
    await u.type(screen.getByLabelText("搜尋服務"), "ngin");
    expect(await names()).toEqual(["nginx"]);
    expect(screen.getByText(/顯示 1 個，共 1 個/)).toBeInTheDocument();
    await u.type(screen.getByLabelText("搜尋服務"), "zzz");
    expect(await screen.findByText("沒有符合條件的服務")).toBeInTheDocument();
  });

  it("says why the host could not be read instead of showing an empty list, and how many were left out", async () => {
    const c = core();
    c.on(`GET ${U}`, {
      status: 200,
      body: { report: null, error: { code: "AGENT_UNSUPPORTED", message: "no host.units", at: NOW } },
    });
    open();
    expect(await screen.findByText(/Agent 太舊/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    c.on(`GET ${U}`, { status: 200, body: { ...report([nginx]), report: { ...report([nginx]).report, skipped: 7 } } });
    await userEvent.setup().click(screen.getByRole("button", { name: "再讀一次" }));
    expect(await screen.findByText("服務太多，還有 7 個沒列出來")).toBeInTheDocument();
  });

  it("does not ask the host for an account that may not read it, and locks changes for a reader", async () => {
    const c = core("auditor");
    open();
    expect(await screen.findByText(/需要這台主機的 host:read/)).toBeInTheDocument();
    expect(c.callsTo(`GET ${U}`)).toHaveLength(0);
  });

  it("shows a unit's dependencies", async () => {
    core("owner", [nginx], deps({ requires: ["network.target"], alsoStops: ["php.service"] }));
    open();
    await userEvent.setup().click(await screen.findByRole("button", { name: "nginx" }));
    const d = await screen.findByRole("dialog", { name: "nginx" });
    expect(await within(d).findByText("network.target")).toBeInTheDocument();
    expect(within(d).getByText("php.service")).toBeInTheDocument();
    expect(within(d).getByText("active (running)")).toBeInTheDocument();
  });
});

describe("actions", () => {
  it("answers the four questions, names what stops too, and runs at once when the plan says the same", async () => {
    const c = core("host_operator", [nginx], deps({ alsoStops: ["php.service"] }));
    c.on(`POST ${B}/change-plans`, { status: 201, body: { plan: plan({ affected: [{ name: "php.service" }] }) } });
    open();
    const u = userEvent.setup();
    await choose(u, "nginx", "重啟");
    const d = await screen.findByRole("dialog", { name: "重啟：nginx？" });
    expect(await within(d).findByText("php")).toBeInTheDocument();
    expect([...d.querySelectorAll(".hx-facts dt")].map((x) => x.textContent)).toEqual([
      "會改什麼",
      "會不會中斷",
      "不受影響",
      "反悔的話",
    ]);
    expect(c.callsTo(`POST ${B}/change-plans`)).toHaveLength(0);
    await u.click(within(d).getByRole("button", { name: "重啟" }));
    const sent = await screen.findByRole("dialog", { name: "已送出重啟：nginx" });
    expect(within(sent).getByRole("link", { name: "查看這個工作" })).toHaveAttribute("href", "/activity?job=job-1");
    expect(c.callsTo(`POST ${B}/change-plans`)[0]!.body).toEqual({
      kind: "host.unit",
      params: { nodeId: "tw-01", unit: "nginx.service", verb: "restart" },
    });
    expect(executed(c)).toHaveLength(1);
  });

  it("stops and shows the plan when more would stop than was shown", async () => {
    const c = core("owner", [nginx]);
    c.on(`POST ${B}/change-plans`, { status: 201, body: { plan: plan({ affected: [{ name: "shop.service" }] }) } });
    open();
    const u = userEvent.setup();
    await choose(u, "nginx", "停止");
    const d = await screen.findByRole("dialog", { name: "停止：nginx？" });
    const go = within(d).getByRole("button", { name: "停止" });
    await waitFor(() => expect(go).toBeEnabled());
    await u.click(go);
    expect(await within(d).findByText("shop")).toBeInTheDocument();
    expect(executed(c)).toHaveLength(0);
    await u.click(within(d).getByRole("button", { name: "停止" }));
    await waitFor(() => expect(executed(c)).toHaveLength(1));
  });

  it("does not stop what HazelminX needs to reach the host", async () => {
    core("owner", [nginx], deps({ carriesPlatform: true }));
    open();
    await choose(userEvent.setup(), "nginx", "停止");
    const d = await screen.findByRole("dialog", { name: "停止：nginx？" });
    expect(await within(d).findByText(/HazelminX 要靠這個服務才連得到/)).toBeInTheDocument();
    expect(within(d).getByRole("button", { name: "停止" })).toBeDisabled();
  });

  it("does not approve a plan Core already approved, and does not run one with a failed check", async () => {
    const c = core("owner", [bluetooth]);
    c.on(`POST ${B}/change-plans`, { status: 201, body: { plan: plan({ state: "approved" }) } });
    open();
    const u = userEvent.setup();
    await choose(u, "bluetooth", "啟動");
    const start = async () => {
      const b = within(await screen.findByRole("dialog")).getByRole("button", { name: "啟動" });
      await waitFor(() => expect(b).toBeEnabled());
      await u.click(b);
    };
    await start();
    await screen.findByRole("dialog", { name: "已送出啟動：bluetooth" });
    expect(c.callsTo(`POST ${B}/change-plans/p1/approve`)).toHaveLength(0);
    await u.click(screen.getByRole("button", { name: "完成" }));

    c.on(`POST ${B}/change-plans`, {
      status: 201,
      body: { plan: plan({ checks: [{ id: "supported", status: "failed", title: "supported" }] }) },
    });
    await choose(u, "bluetooth", "啟動");
    await start();
    expect(await screen.findByText("這個服務現在不能做這個動作。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "啟動" })).toBeDisabled();
    expect(executed(c)).toHaveLength(1);
  });
});

const OWN = "[Service]\nNice=5\n";
const config = (over = {}) => ({
  collectedAt: NOW,
  unit: "nginx.service",
  files: [
    { path: "/lib/systemd/system/nginx.service", sha256: "a", content: "[Service]\nExecStart=/usr/sbin/nginx\n" },
  ],
  ownPath: "/etc/systemd/system/nginx.service.d/90-hazelminx.conf",
  own: { path: "/etc/systemd/system/nginx.service.d/90-hazelminx.conf", sha256: "b", content: OWN },
  needsReload: false,
  refusal: null,
  ...over,
});
const configPlan = (over: Record<string, unknown> = {}) =>
  plan({
    kind: "host.unit-config",
    params: { nodeId: "tw-01", unit: "nginx.service", draft: "d1" },
    approval: { required: true, ownerRequired: true, autoApproved: false, action: "host:write" },
    changes: [
      { path: config().ownPath, op: "change", secret: true },
      { path: "[Service] Nice", op: "remove", before: "Nice=5" },
      { path: "[Service] Nice", op: "add", after: "Nice=10" },
      { path: "[Service] Environment DB_PASSWORD", op: "add", secret: true },
    ],
    checks: [{ id: "runs-programs", status: "high_risk", title: "runs-programs" }],
    ...over,
  });

describe("settings (SYS-005)", () => {
  const edit = async (c: ReturnType<typeof fakeCore>, text: string) => {
    c.on(`GET ${U}/nginx.service/config`, { status: 200, body: { config: config(), error: null } });
    open();
    const u = userEvent.setup();
    await choose(u, "nginx", "改設定檔");
    const d = await screen.findByRole("dialog", { name: "nginx 的設定" });
    const area = await within(d).findByLabelText(/你加的設定/);
    expect(area).toHaveValue(OWN);
    expect(within(d).getByRole("button", { name: "看差異" })).toBeDisabled();
    await u.clear(area);
    await u.click(area);
    await u.paste(text);
    return { u, d };
  };

  it("shows the difference and the checks before anything is written, then where the old file is kept", async () => {
    const c = core();
    c.on(`POST ${U}/nginx.service/config/drafts`, { status: 201, body: { draft: "d1" } });
    c.on(`POST ${B}/change-plans`, { status: 201, body: { plan: configPlan() } });
    c.on(`GET ${B}/jobs/job-1`, {
      status: 200,
      body: { job: { id: "job-1", state: "succeeded", evidence: ["backup:/var/lib/hazelminx/backups/b"] } },
    });
    const text = "[Service]\nNice=10\nEnvironment=DB_PASSWORD=hunter2\n";
    const { u, d } = await edit(c, text);
    await u.click(within(d).getByRole("button", { name: "看差異" }));
    const review = await screen.findByRole("dialog", { name: "套用到 nginx？" });
    expect(c.callsTo(`POST ${U}/nginx.service/config/drafts`)[0]!.body).toEqual({ expected: "b", content: text });
    const diff = within(review).getByRole("list", { name: "前後差異" });
    expect(
      within(diff)
        .getAllByRole("listitem")
        .map((x) => x.textContent),
    ).toEqual(["−移除Nice=5", "+新增Nice=10", "+新增[Service] Environment DB_PASSWORD （可能是密碼，不顯示內容）"]);
    expect(review.textContent).not.toContain("hunter2");
    expect(within(review).getByText("高風險")).toBeInTheDocument();
    expect(executed(c)).toHaveLength(0);
    await u.click(within(review).getByRole("button", { name: "套用" }));
    expect(await screen.findByText("/var/lib/hazelminx/backups/b")).toBeInTheDocument();
  });

  it("says why the host refused the settings, without a promise that they were written", async () => {
    const c = core();
    c.on(`POST ${U}/nginx.service/config/drafts`, { status: 201, body: { draft: "d1" } });
    c.on(`POST ${B}/change-plans`, { status: 201, body: { plan: configPlan() } });
    const why = "systemd does not accept the settings; nothing was changed: Unknown key 'Nise'";
    c.on(`GET ${B}/jobs/job-1`, {
      status: 200,
      body: { job: { id: "job-1", state: "failed", stateReason: why, errorCode: "UNIT_ACTION_FAILED" } },
    });
    const { u, d } = await edit(c, "[Service]\nNise=10\n");
    await u.click(within(d).getByRole("button", { name: "看差異" }));
    await u.click(await screen.findByRole("button", { name: "套用" }));
    expect(await screen.findByText(new RegExp("Unknown key 'Nise'"))).toBeInTheDocument();
    expect(screen.getByText(/設定沒有套用成功/)).toBeInTheDocument();
    expect(screen.queryByText(/設定已寫入/)).toBeNull();
  });

  it("keeps the text when going back, and withdraws the plan made from it", async () => {
    const c = core();
    c.on(`POST ${U}/nginx.service/config/drafts`, { status: 201, body: { draft: "d1" } });
    c.on(`POST ${B}/change-plans`, { status: 201, body: { plan: configPlan() } });
    const { u, d } = await edit(c, "[Service]\nNice=10\n");
    await u.click(within(d).getByRole("button", { name: "看差異" }));
    // Closing at the difference would drop the text just as closing the editor does, so it asks too.
    await screen.findByRole("button", { name: "回去改" });
    await u.keyboard("{Escape}");
    await u.click(await screen.findByRole("button", { name: "繼續編輯" }));
    await u.click(screen.getByRole("button", { name: "回去改" }));
    expect(await screen.findByLabelText(/你加的設定/)).toHaveValue("[Service]\nNice=10\n");
    await waitFor(() => expect(c.callsTo(`POST ${B}/change-plans/p1/withdraw`)).toHaveLength(1));
  });

  it("leaves the approval to an owner", async () => {
    const c = core("host_operator");
    c.on(`POST ${U}/nginx.service/config/drafts`, { status: 201, body: { draft: "d1" } });
    c.on(`POST ${B}/change-plans`, { status: 201, body: { plan: configPlan() } });
    const { u, d } = await edit(c, "[Service]\nNice=10\n");
    await u.click(within(d).getByRole("button", { name: "看差異" }));
    expect(await screen.findByText(/這個計畫要由擁有者批准/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "套用" })).toBeNull();
  });

  it("puts both versions side by side when someone changed the file, and writes neither", async () => {
    const c = core();
    const theirs = "[Service]\nNice=-5\n";
    c.on(
      `POST ${U}/nginx.service/config/drafts`,
      apiError(409, "VERSION_MISMATCH", {
        details: { current: config({ own: { path: config().ownPath, sha256: "z", content: theirs } }) },
      }),
    );
    const { u, d } = await edit(c, "[Service]\nNice=10\n");
    await u.click(within(d).getByRole("button", { name: "看差異" }));
    expect((await screen.findByLabelText("你的版本")).textContent).toContain("Nice=10");
    expect(screen.getByLabelText("目前的版本").textContent).toContain("Nice=-5");
    expect(c.callsTo(`POST ${B}/change-plans`)).toHaveLength(0);
    await u.click(screen.getByRole("button", { name: "載入目前版本再改" }));
    expect(await screen.findByLabelText(/你加的設定/)).toHaveValue(theirs);
  });

  it("asks before typed settings are dropped, and offers no editor where settings cannot be changed", async () => {
    const c = core();
    const { u } = await edit(c, "[Service]\nNice=10\n");
    await u.keyboard("{Escape}");
    expect(await screen.findByRole("group", { name: "輸入的內容還沒儲存。" })).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "不儲存，關閉" }));
    c.on(`GET ${U}/nginx.service/config`, {
      status: 200,
      body: { config: config({ refusal: "the unit belongs to HazelminX" }), error: null },
    });
    await choose(u, "nginx", "改設定檔");
    expect(await screen.findByText("the unit belongs to HazelminX")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /你加的設定/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "移除設定" })).toBeNull();
  });
});

describe("plans opened from 待批准", () => {
  it("opens the review, and says so for a plan of another host or one already handled", async () => {
    const c = core();
    c.on(`GET ${B}/change-plans/p1`, { status: 200, body: { plan: configPlan() } });
    c.on(`GET ${B}/change-plans/p2`, {
      status: 200,
      body: { plan: configPlan({ id: "p2", params: { nodeId: "other", unit: "nginx.service", draft: "d" } }) },
    });
    c.on(`GET ${B}/change-plans/p3`, { status: 200, body: { plan: plan({ id: "p3", state: "executed" }) } });
    const router = open("/nodes/tw-01/system?unit-plan=p1");
    expect(await screen.findByRole("dialog", { name: "套用到 nginx？" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "回去改" })).toBeNull();
    for (const id of ["p2", "p3"]) {
      await router.navigate(`/nodes/tw-01/system?unit-plan=${id}`);
      await waitFor(() => {
        expect(c.callsTo(`GET ${B}/change-plans/${id}`)).toHaveLength(1);
        expect(screen.getByText(/網址裡的計畫不是這台主機的服務/)).toBeInTheDocument();
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    }
  });
});
