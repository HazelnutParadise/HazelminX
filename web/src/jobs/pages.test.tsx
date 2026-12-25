import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../app/App";
import { routes } from "../app/routes";
import { initI18n } from "../i18n";
import { list, node, ROLES } from "../nodes/fixtures";
import { apiError, fakeCore, type FakeCall } from "../test/fakeCore";
import { groupOf, type Job } from "./api";
import { formatDuration, requesterLabel, stepSeconds } from "./model";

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
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function job(over: Partial<Job>): Job {
  return {
    id: "job_1",
    requestId: "r1",
    requestHash: "h",
    kind: "compose.deploy",
    state: "succeeded",
    progress: 100,
    currentStep: 0,
    steps: [],
    cancellable: false,
    cancelRequested: false,
    reversible: false,
    retryCount: 0,
    planVersion: 1,
    controlGeneration: 0,
    lastEventSeq: 0,
    budget: {} as Job["budget"],
    createdAt: ago(60),
    updatedAt: ago(60),
    ...over,
  };
}

const running = job({
  id: "job_run",
  state: "running",
  requester: "u1",
  node: "fp-tw",
  resources: [{ kind: "compose-project", id: "report" } as never],
  createdAt: ago(1),
  startedAt: ago(1),
  currentStep: 2,
  cancellable: true,
  steps: [
    {
      index: 0,
      name: "fetch source",
      status: "done",
      startedAt: ago(1),
      finishedAt: new Date(Date.now() - 52_000).toISOString(),
    },
    { index: 1, name: "build image", status: "done", startedAt: ago(1), finishedAt: ago(0) },
    {
      index: 2,
      name: "start and check",
      status: "running",
      startedAt: ago(0),
      logTail: ["starting web", "health 2 / 3"],
    },
    { index: 3, name: "switch traffic", status: "pending" },
    { index: 4, name: "stop old", status: "pending" },
  ] as never,
});
const failed = job({
  id: "job_fail",
  state: "failed",
  requester: "u2",
  node: "fp-tw",
  resources: [{ kind: "compose-project", id: "shop" } as never],
  createdAt: ago(38),
  errorCode: "PRECHECK_FAILED",
  stateReason: "the file system at /data on this host has no free inodes",
  diagnostics: {
    errorSummary: "the file system at /data on this host has no free inodes",
    suggestedActions: ["free-space", "choose-another-destination"],
  } as never,
});
const done = job({
  id: "job_done",
  state: "succeeded",
  kind: "node.recheck",
  requester: "system:nodes",
  node: "fp-tw",
  createdAt: ago(600),
});

function page(items: Job[], extra: Record<string, unknown> = {}) {
  return {
    items,
    page: {
      limit: 50,
      queryCap: 10000,
      timeoutSeconds: 10,
      total: items.length,
      capped: false,
      timedOut: false,
      sort: "-createdAt",
      ...extra,
    },
  };
}

function session(role = "owner") {
  return {
    status: 200,
    body: {
      kind: "session",
      user: { id: "u1", username: "tim", displayName: "Tim", status: "active", version: 1, timeZone: "" },
      assignments: [{ id: "a1", userId: "u1", role, scope: { kind: "global", id: "*" } }],
      secondFactorEnrollmentRequired: false,
    },
  };
}

/** A Core whose job list honours the state filter, like the real one. */
function coreWith(jobs: Job[], role = "owner") {
  return fakeCore({
    [`GET ${B}/auth/session`]: session(role),
    [`GET ${B}/roles`]: {
      status: 200,
      body: role === "owner" ? ROLES : { roles: [{ role, actions: ["nodes:read"] }] },
    },
    [`GET ${B}/nodes`]: {
      status: 200,
      body: list([node({ id: "tw-01", name: "hazel-tw-01", fingerprint: "fp-tw" } as never)]),
    },
    [`GET ${B}/jobs`]: (c: FakeCall) => {
      const states = c.query.getAll("state");
      const kind = c.query.get("kind");
      const rows = jobs.filter((j) => (states.length === 0 || states.includes(j.state)) && (!kind || j.kind === kind));
      const limit = Number(c.query.get("limit") ?? 50);
      return { status: 200, body: { ...page(rows.slice(0, limit)), page: { ...page(rows).page, limit } } };
    },
    ...Object.fromEntries(jobs.map((j) => [`GET ${B}/jobs/${j.id}`, { status: 200, body: { job: j } }])),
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

describe("activity › jobs", () => {
  it("lists jobs with what they do, on what, their state, who started them and when", async () => {
    coreWith([running, failed, done]);
    renderAt("/activity");
    await screen.findByRole("heading", { level: 1, name: "活動" });
    const table = await screen.findByRole("table");
    const row = (text: string) => within(table).getByText(text).closest("tr")!;
    expect(within(row("report")).getByText("部署")).toBeInTheDocument();
    expect(within(row("report")).getByText("第 3 步，共 5 步")).toBeInTheDocument();
    expect(within(row("report")).getByText("進行中")).toBeInTheDocument();
    expect(within(row("report")).getByText("Tim")).toBeInTheDocument();
    expect(within(row("report")).getByText("hazel-tw-01")).toBeInTheDocument();
    expect(within(row("shop")).getByText("失敗")).toBeInTheDocument();
    expect(within(row("shop")).getByText("其他帳號")).toBeInTheDocument();
    expect(within(row("shop")).getByRole("button", { name: "看原因：部署 shop" })).toBeInTheDocument();
    expect(within(row("重新檢查主機")).getByText("平台")).toBeInTheDocument();
    expect(await screen.findByText("1 件工作正在做，1 件沒有完成。")).toBeInTheDocument();
    expect(screen.getByText("已顯示 3 筆，共 3 筆")).toBeInTheDocument();
  });

  it("shows the number of jobs under way in the top bar", async () => {
    coreWith([running, failed, done]);
    renderAt("/activity");
    expect(await screen.findByRole("link", { name: "進行中的工作 · 1 件進行中" })).toBeInTheDocument();
  });

  it("filters on the server and keeps the filter in the address", async () => {
    const core = coreWith([running, failed, done]);
    const router = renderAt("/activity");
    const table = await screen.findByRole("table");
    await userEvent.click(await screen.findByRole("button", { name: "沒完成 1" }));
    await waitFor(() => expect(within(table).queryByText("report")).not.toBeInTheDocument());
    expect(within(screen.getByRole("table")).getByText("shop")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?result=failed");
    const filtered = core
      .callsTo(`GET ${B}/jobs`)
      .filter((c) => c.query.get("limit") === "50" && c.query.getAll("state").length > 0);
    expect(filtered.at(-1)!.query.getAll("state")).toEqual(["failed", "rolled_back", "needs_attention", "unknown"]);
    expect(filtered.at(-1)!.query.get("sort")).toBe("-createdAt");
  });

  it("filters by project and finds jobs by commit or branch, keeping both in the address (ticket 017.1)", async () => {
    const core = coreWith([running, failed, done]);
    core.on(`GET ${B}/projects`, {
      status: 200,
      body: page([{ id: "prj_1", name: "shop", displayName: "Shop site" }] as never),
    });
    const router = renderAt("/activity");
    await screen.findByRole("table");
    await userEvent.click(await screen.findByRole("combobox", { name: "專案" }));
    await userEvent.click(await screen.findByRole("option", { name: "Shop site" }));
    await waitFor(() => expect(router.state.location.search).toBe("?project=prj_1"));
    await userEvent.type(screen.getByLabelText("commit 或分支"), "  3F9a ");
    // Sent once typing pauses, trimmed.
    await waitFor(() => expect(router.state.location.search).toBe("?project=prj_1&q=3F9a"), { timeout: 3000 });
    await waitFor(() => {
      const last = core
        .callsTo(`GET ${B}/jobs`)
        .filter((c) => c.query.get("limit") === "50")
        .at(-1)!;
      expect(last.query.get("project")).toBe("prj_1");
      expect(last.query.get("q")).toBe("3F9a");
    });
    // Not one request per key: "3F9a" was typed in six key presses.
    const searches = core.callsTo(`GET ${B}/jobs`).filter((c) => c.query.get("limit") === "50" && c.query.has("q"));
    expect(new Set(searches.map((c) => c.query.get("q")))).toEqual(new Set(["3F9a"]));
  });

  it("opens with the project and search from the address, and shows the branch and short commit of a deployment", async () => {
    const fromGit = {
      ...done,
      id: "job_git",
      labels: { project: "prj_1", ref: "refs/heads/main", commit: "3f9a2c1d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b" },
    } as Job;
    const core = coreWith([fromGit]);
    renderAt("/activity?project=prj_1&q=main");
    const table = await screen.findByRole("table");
    expect(await within(table).findByText("main · 3f9a2c1")).toBeInTheDocument();
    expect(screen.getByLabelText("commit 或分支")).toHaveValue("main");
    const first = core.callsTo(`GET ${B}/jobs`).find((c) => c.query.get("limit") === "50")!;
    expect(first.query.get("project")).toBe("prj_1");
    expect(first.query.get("q")).toBe("main");
  });

  it("a search that finds nothing says nothing matches, and clearing empties the box too", async () => {
    const core = coreWith([]);
    const router = renderAt("/activity?q=zzz");
    expect(await screen.findByText("沒有符合的工作")).toBeInTheDocument();
    expect(screen.queryByText("還沒有任何工作")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "清除篩選" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(screen.getByLabelText("commit 或分支")).toHaveValue("");
    // The cleared box does not put the old search back.
    await new Promise((r) => setTimeout(r, 450));
    expect(router.state.location.search).toBe("");
    expect(core.callsTo(`GET ${B}/jobs`).at(-1)!.query.has("q")).toBe(false);
  });

  it("an account that reads no project gets no project filter, and the search is still there", async () => {
    coreWith([running]);
    renderAt("/activity");
    await screen.findByRole("table");
    expect(screen.queryByRole("combobox", { name: "專案" })).toBeNull();
    expect(screen.getByLabelText("commit 或分支")).toBeInTheDocument();
  });

  it("says so when nothing matches, and offers to clear the filters", async () => {
    coreWith([done]);
    renderAt("/activity?result=failed");
    expect(await screen.findByText("沒有符合的工作")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "清除篩選" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("an empty platform says what will appear here instead of showing zeros", async () => {
    coreWith([]);
    renderAt("/activity");
    expect(await screen.findByText("還沒有任何工作")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("says when the list is capped or the count is unknown", async () => {
    const core = coreWith([running]);
    core.on(`GET ${B}/jobs`, { status: 200, body: page([running], { capped: true, total: 25000, nextCursor: "c1" }) });
    renderAt("/activity");
    expect(await screen.findByText("已顯示 1 筆 · 可瀏覽前 10,000 筆／總數 25,000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "載入更多" })).toBeInTheDocument();
    // A capped count is a lower bound: the lead and the top bar do not pass it off as the number.
    expect(screen.queryByText(/件工作正在做/)).not.toBeInTheDocument();
  });

  it("an account without platform:read is told why instead of getting an error", async () => {
    const core = coreWith([running], "host_operator");
    renderAt("/activity");
    expect(await screen.findByText("這個帳號不能看工作")).toBeInTheDocument();
    expect(core.callsTo(`GET ${B}/jobs`)).toHaveLength(0);
  });

  it("a failed read shows Core's error, not an empty list", async () => {
    const core = coreWith([running]);
    core.on(`GET ${B}/jobs`, apiError(503, "PLATFORM_DEGRADED"));
    renderAt("/activity");
    expect(await screen.findByText(/platform_degraded/)).toBeInTheDocument();
    expect(screen.queryByText("還沒有任何工作")).not.toBeInTheDocument();
  });
});

describe("job panel", () => {
  it("opens from a row, shows each step with how long it took, and closing leaves the job alone", async () => {
    const core = coreWith([running, failed, done]);
    const router = renderAt("/activity");
    const table = await screen.findByRole("table");
    await userEvent.click(within(table).getByRole("button", { name: "查看：部署 report" }));
    const dialog = await screen.findByRole("dialog", { name: "部署 report" });
    expect(router.state.location.search).toBe("?job=job_run");
    const steps = within(dialog).getByRole("list", { name: "步驟" });
    expect(within(steps).getAllByRole("listitem")).toHaveLength(5);
    expect(within(steps).getByText("fetch source").closest("li")).toHaveTextContent("8 秒");
    const current = within(steps).getByText("start and check").closest("li")!;
    expect(current).toHaveAttribute("aria-current", "step");
    expect(within(current).getByText(/health 2 \/ 3/)).toBeInTheDocument();
    expect(within(dialog).getByText("可以關掉這個面板，工作不會中斷。")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "關閉" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(core.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("a reload or a new sign-in lands on the same job: the address is enough", async () => {
    coreWith([running]);
    renderAt("/activity?job=job_run");
    expect(await screen.findByRole("dialog", { name: "部署 report" })).toBeInTheDocument();
  });

  it("a job that did not finish says what happened, the evidence and what to do next", async () => {
    coreWith([failed]);
    renderAt("/activity?job=job_fail");
    const dialog = await screen.findByRole("dialog", { name: "部署 shop" });
    expect(within(dialog).getByText("工作失敗，沒有完成")).toBeInTheDocument();
    expect(within(dialog).getByText(/no free inodes/)).toBeInTheDocument();
    expect(within(dialog).getByText(/PRECHECK_FAILED/)).toBeInTheDocument();
    expect(within(dialog).getByText("清出磁碟空間後再試")).toBeInTheDocument();
    expect(within(dialog).getByText("換一個位置")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /取消/ })).not.toBeInTheDocument();
  });

  it("cancel asks Core and then shows that a stop was requested", async () => {
    const core = coreWith([running]);
    core.on(`POST ${B}/jobs/job_run/cancel`, () => {
      core.on(`GET ${B}/jobs/job_run`, {
        status: 200,
        body: { job: { ...running, cancelRequested: true, state: "cancel_requested" } },
      });
      return { status: 202, body: { job: running, deduplicated: false } };
    });
    renderAt("/activity?job=job_run");
    const dialog = await screen.findByRole("dialog", { name: "部署 report" });
    await userEvent.click(await within(dialog).findByRole("button", { name: "取消部署" }));
    expect(await within(dialog).findByText(/已經要求停止/)).toBeInTheDocument();
    expect(core.callsTo(`POST ${B}/jobs/job_run/cancel`)).toHaveLength(1);
    expect(within(dialog).queryByRole("button", { name: "取消部署" })).not.toBeInTheDocument();
  });

  it("a step that cannot be interrupted disables cancel and says why", async () => {
    coreWith([{ ...running, cancellable: false }]);
    renderAt("/activity?job=job_run");
    const dialog = await screen.findByRole("dialog", { name: "部署 report" });
    expect(await within(dialog).findByRole("button", { name: "取消部署" })).toBeDisabled();
    expect(within(dialog).getByText("目前這一步不能中斷。")).toBeInTheDocument();
  });

  it("a job that does not exist shows Core's answer", async () => {
    coreWith([running]);
    renderAt("/activity?job=nope");
    const dialog = await screen.findByRole("dialog", { name: "工作" });
    expect(await within(dialog).findByText(/not_found/)).toBeInTheDocument();
  });
});

describe("links to a job", () => {
  it("open that job, also from the address it used to have", async () => {
    coreWith([running]);
    renderAt(`/jobs/${running.id}`);
    expect(await screen.findByRole("dialog", { name: "部署 report" })).toBeInTheDocument();
  });

  it("all come from jobHref: a hand-written /jobs/ address once lost the job", () => {
    const files = import.meta.glob<string>("../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
    const wrong = Object.entries(files)
      .filter(([f, src]) => !/\.test\.tsx?$/.test(f) && /[`"']\/jobs\/\$\{/.test(src))
      .map(([f]) => f);
    expect(wrong).toEqual([]);
  });
});

describe("untrusted text from hosts and requests", () => {
  it("is shown as text: markup in a kind, a target, a step name or its output is never rendered", async () => {
    const payload = '<img src=x onerror="window.__hx_xss=1">';
    const evil = job({
      id: "job_evil",
      state: "failed",
      kind: payload,
      resources: [{ kind: "compose-project", id: payload } as never],
      stateReason: payload,
      diagnostics: { errorSummary: payload, suggestedActions: [payload] } as never,
      steps: [
        { index: 0, name: payload, status: payload, logTail: [payload], error: { code: payload, summary: payload } },
      ] as never,
    });
    coreWith([evil]);
    renderAt("/activity?job=job_evil");
    const dialog = await screen.findByRole("dialog");
    expect((await within(dialog).findAllByText(payload, { exact: false })).length).toBeGreaterThan(0);
    expect(document.querySelector("img[src='x']")).toBeNull();
    expect((window as unknown as { __hx_xss?: number }).__hx_xss).toBeUndefined();
  });
});

describe("job model", () => {
  const t = ((k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ""}`) as never;
  it("an unknown state counts as a problem, never as finished", () => {
    expect(groupOf("something_new")).toBe("failed");
    expect(groupOf("succeeded")).toBe("done");
    expect(groupOf("cancel_requested")).toBe("active");
  });
  it("formats durations by size", () => {
    expect(formatDuration(8, t)).toBe('jobs.duration.s{"s":8}');
    expect(formatDuration(62, t)).toBe('jobs.duration.ms{"m":1,"s":"02"}');
    expect(formatDuration(7500, t)).toBe('jobs.duration.hm{"h":2,"m":"05"}');
  });
  it("a step that has not started has no duration, and a broken time is not a zero", () => {
    const now = new Date("2026-11-12T00:00:10Z");
    expect(stepSeconds({ status: "pending" } as never, now)).toBeUndefined();
    expect(stepSeconds({ startedAt: "garbage" } as never, now)).toBeUndefined();
    expect(stepSeconds({ startedAt: "2026-11-12T00:00:00Z" } as never, now)).toBe(10);
  });
  it("names who started a job without showing raw ids", () => {
    const names = new Map([["u1", "Tim"]]);
    expect(requesterLabel("u1", names, t)).toBe("Tim");
    expect(requesterLabel("u9", names, t)).toBe("jobs.requester.account");
    expect(requesterLabel("system:nodes", names, t)).toBe("jobs.requester.system");
    expect(requesterLabel(undefined, names, t)).toBe("jobs.requester.unknown");
  });
});
