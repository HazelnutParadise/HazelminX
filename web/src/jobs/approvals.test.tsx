import { render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { ApiError } from "../api/client";
import { AppProviders } from "../app/App";
import { routes } from "../app/routes";
import { VersionConflict } from "../components/VersionConflict";
import { initI18n } from "../i18n";
import { list, ROLES } from "../nodes/fixtures";
import { apiError, fakeCore } from "../test/fakeCore";
import { planHref } from "./paths";

const B = "/management/v1";
const PLANS = `GET ${B}/change-plans`;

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

const meta = (total: number) => ({
  limit: 200,
  queryCap: 10000,
  timeoutSeconds: 10,
  total,
  capped: false,
  timedOut: false,
  sort: "expiresAt",
});
const plan = (over: Record<string, unknown> = {}) => ({
  id: "pln_1",
  kind: "compose.deploy",
  state: "awaiting_approval",
  summary: "deploy shop-production-app on hazel-tw-01 · production",
  risk: "high",
  digest: "sha256:abc",
  executable: false,
  createdAt: "2026-11-29T05:00:00Z",
  updatedAt: "2026-11-29T05:00:00Z",
  expiresAt: "2026-11-29T06:00:00Z",
  requestedBy: { id: "u2", name: "mei" },
  approval: { action: "projects:deploy", required: true, ownerRequired: true, autoApproved: false },
  targets: [],
  checks: [],
  changes: [],
  affected: [],
  params: { projectId: "prj_1", environmentId: "env_p" },
  ...over,
});

function core(plans: unknown, role = "owner") {
  return fakeCore({
    [`GET ${B}/auth/session`]: {
      status: 200,
      body: {
        kind: "session",
        user: { id: "u1", username: "tim", displayName: "Tim", status: "active", version: 1, timeZone: "" },
        assignments: [{ id: "a1", userId: "u1", role, scope: { kind: "global", id: "*" } }],
        secondFactorEnrollmentRequired: false,
      },
    },
    [`GET ${B}/roles`]: { status: 200, body: role === "owner" ? ROLES : { roles: [{ role, actions: [] }] } },
    [`GET ${B}/nodes`]: { status: 200, body: list([]) },
    [PLANS]: plans as never,
  });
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

describe("活動 › 待批准 (ticket 016.2)", () => {
  it("lists the plans awaiting approval, soonest limit first, each with the way to its approval", async () => {
    const c = core({
      status: 200,
      body: {
        items: [
          plan(),
          plan({
            id: "pln_2",
            summary: "deploy blog on hazel-jp-02 · staging",
            risk: "normal",
            approval: { required: true, ownerRequired: false },
          }),
        ],
        page: meta(2),
      },
    });
    renderAt("/activity/approvals");
    const first = (await screen.findByText("deploy shop-production-app on hazel-tw-01 · production")).closest("tr")!;
    expect(first).toHaveTextContent("高風險");
    expect(first).toHaveTextContent("要擁有者批准");
    expect(first).toHaveTextContent("mei");
    expect(within(first).getByRole("link", { name: /查看/ })).toHaveAttribute(
      "href",
      "/projects/prj_1/env_p/deploys?plan=pln_1",
    );
    const second = screen.getByText("deploy blog on hazel-jp-02 · staging").closest("tr")!;
    expect(second).toHaveTextContent("一般");
    expect(second).not.toHaveTextContent("要擁有者批准");
    // Only plans still waiting are asked for, ordered by their time limit; Core leaves out expired ones
    // and plans with a target this account may not see.
    const q = c.callsTo(PLANS)[0]!.query;
    expect(q.getAll("state")).toEqual(["awaiting_approval"]);
    expect(q.get("sort")).toBe("expiresAt");
    expect(screen.getByText("已顯示 2 筆，共 2 筆")).toBeInTheDocument();
  });

  it("is reachable from the jobs tab, and does not need the permission to read jobs", async () => {
    core({ status: 200, body: { items: [plan()], page: meta(1) } }, "project_admin");
    renderAt("/activity");
    expect(await screen.findByText("這個帳號不能看工作")).toBeInTheDocument();
    const tab = screen.getByRole("link", { name: "待批准" });
    expect(tab).toHaveAttribute("href", "/activity/approvals");
    renderAt("/activity/approvals");
    expect(await screen.findByText("deploy shop-production-app on hazel-tw-01 · production")).toBeInTheDocument();
  });

  it("says so when nothing awaits approval", async () => {
    core({ status: 200, body: { items: [], page: meta(0) } });
    renderAt("/activity/approvals");
    expect(await screen.findByText("沒有等待批准的變更")).toBeInTheDocument();
  });

  it("a list that cannot be read is a failure, not an empty list", async () => {
    core(apiError(500, "INTERNAL"));
    renderAt("/activity/approvals");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("讀不到待批准的變更");
    expect(screen.queryByText("沒有等待批准的變更")).toBeNull();
  });

  it("a plan of a kind without a screen is listed with a note, not a link that leads nowhere", async () => {
    core({ status: 200, body: { items: [plan({ kind: "disk.format", summary: "format sdb1" })], page: meta(1) } });
    renderAt("/activity/approvals");
    const row = (await screen.findByText("format sdb1")).closest("tr")!;
    expect(row).toHaveTextContent("這種計畫還沒有畫面可以批准");
    expect(within(row).queryByRole("link")).toBeNull();
    expect(planHref({ kind: "compose.deploy", id: "p", params: {} } as never)).toBeNull();
  });

  it("a restart or power-off plan is reviewed on its host's page", () => {
    expect(planHref({ kind: "host.power", id: "plan 1", params: { nodeId: "tw/01", mode: "reboot" } } as never)).toBe(
      "/nodes/tw%2F01?power-plan=plan%201",
    );
    expect(planHref({ kind: "host.power", id: "p", params: {} } as never)).toBeNull();
  });
});

describe("VersionConflict (T-030)", () => {
  const conflict = (details: Record<string, unknown>) =>
    new ApiError({ status: 412, code: "VERSION_MISMATCH", message: "changed", raw: "", details });

  it("puts the edit next to what is saved now, the fields that differ first and marked", () => {
    render(
      <VersionConflict
        error={conflict({
          currentVersion: 7,
          yours: { name: "tw-main", tags: ["a", "b"], group: "" },
          current: { name: "tw-prod", tags: ["a", "b"], group: "" },
          conflictingFields: ["name"],
        })}
        labels={{ name: "顯示名稱", tags: "標籤" }}
        onDiscard={() => {}}
        onReload={() => {}}
      />,
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("顯示名稱 · 不一樣");
    expect(
      within(rows[0]!)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["tw-main", "tw-prod"]);
    // A field with no label on this screen is shown by its API name; an empty value is a dash, not blank.
    expect(rows.map((r) => r.querySelector("th")!.textContent)).toEqual(["顯示名稱 · 不一樣", "group", "標籤"]);
    expect(
      within(rows[1]!)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["—", "—"]);
    expect(
      within(rows[2]!)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["a, b", "a, b"]);
    expect(screen.getByRole("alert")).toHaveTextContent("目前存的是第 7 版");
  });

  it("without the two versions it still says what happened and offers both ways out", () => {
    const onDiscard = vi.fn();
    render(<VersionConflict error={conflict({})} onDiscard={onDiscard} onReload={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("你的修改沒有送出，也沒有蓋掉別人的。");
    expect(screen.queryByRole("table")).toBeNull();
    screen.getByRole("button", { name: "放棄修改" }).click();
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "載入目前版本再改" })).toBeInTheDocument();
  });

  it("draws hidden characters in someone else's value as marks", () => {
    render(
      <VersionConflict
        error={conflict({ yours: { name: "a" }, current: { name: "x‮y" }, conflictingFields: ["name"] })}
        onDiscard={() => {}}
        onReload={() => {}}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("x⟨U+202E⟩y");
  });
});
