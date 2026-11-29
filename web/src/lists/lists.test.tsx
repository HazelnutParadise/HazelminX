import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../app/App";
import { initI18n } from "../i18n";
import { setAccountTimeZone } from "../lib/time";
import { apiError, fakeCore } from "../test/fakeCore";
import { readWholeList, type PageMeta } from "./api";
import { columnsOf } from "./columns";
import { ListFoot } from "./ListFoot";
import { ListQueryResult } from "./ListQueryResult";
import { useShownRows } from "./useShownRows";

const B = "/management/v1";

beforeAll(() => {
  initI18n("zh-TW");
  setAccountTimeZone("Asia/Taipei");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const meta = (over: Partial<PageMeta> = {}): PageMeta => ({
  limit: 50,
  queryCap: 10000,
  timeoutSeconds: 10,
  total: 3,
  capped: false,
  timedOut: false,
  sort: "name",
  ...over,
});

function renderFoot(page: PageMeta, shown: number, onMore?: () => void) {
  const router = createMemoryRouter(
    [
      { path: "/", element: <ListFoot shown={shown} page={page} onMore={onMore} /> },
      { path: "/activity", element: <p>job panel</p> },
    ],
    { initialEntries: ["/"] },
  );
  render(
    <AppProviders status={{}}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

describe("ListFoot (ROB-008)", () => {
  it("states how many rows are shown and the list's bounds", () => {
    fakeCore();
    renderFoot(meta(), 3);
    expect(screen.getByText("已顯示 3 筆，共 3 筆")).toBeInTheDocument();
    expect(screen.getByText("每頁 50 筆 · 最多瀏覽 10,000 筆 · 查詢 10 秒逾時")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("over the cap: the first N of M, and the whole query can run as a job (T-182)", async () => {
    const core = fakeCore({
      [`POST ${B}/list-queries`]: { status: 202, body: { jobId: "job_q1", deduplicated: false, job: {}, links: {} } },
    });
    const router = renderFoot(
      meta({ capped: true, total: 25000, backgroundQuery: { list: "nodes", sort: "name", filters: { tag: ["db"] } } }),
      10000,
    );
    expect(screen.getByText("已顯示 10,000 筆 · 可瀏覽前 10,000 筆／總數 25,000")).toBeInTheDocument();
    // Capped lists have no next page to load.
    expect(screen.queryByRole("button", { name: "載入更多" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "改成背景工作" }));
    await waitFor(() => expect(router.state.location.search).toBe("?job=job_q1"));
    expect(router.state.location.pathname).toBe("/activity");
    const sent = core.callsTo(`POST ${B}/list-queries`)[0]!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ list: "nodes", sort: "name", filters: { tag: ["db"] } });
    expect(sent.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a count that timed out is 'unknown', never the number of rows that happen to be shown (T-164)", () => {
    fakeCore();
    // Core sends null for a count that timed out; the generated type only knows "absent".
    renderFoot(meta({ timedOut: true, total: null as unknown as undefined, backgroundQuery: { list: "jobs" } }), 120);
    expect(screen.getByText("已顯示 120 筆 · 查詢逾時，總數未知")).toBeInTheDocument();
    expect(screen.queryByText(/共 120 筆/)).toBeNull();
    expect(screen.getByRole("button", { name: "改成背景工作" })).toBeInTheDocument();
  });

  it("a second click sends the same request, so Core makes one job", async () => {
    let n = 0;
    const core = fakeCore({
      [`POST ${B}/list-queries`]: () =>
        ++n === 1 ? apiError(503, "PLATFORM_DEGRADED") : apiError(503, "PLATFORM_DEGRADED"),
    });
    renderFoot(meta({ capped: true, total: 25000, backgroundQuery: { list: "nodes" } }), 10000);
    await userEvent.click(screen.getByRole("button", { name: "改成背景工作" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("平台目前只能讀取，不能變更。");
    await userEvent.click(screen.getByRole("button", { name: "改成背景工作" }));
    await waitFor(() => expect(core.callsTo(`POST ${B}/list-queries`)).toHaveLength(2));
    const ids = core.callsTo(`POST ${B}/list-queries`).map((c) => (c.body as { requestId: string }).requestId);
    expect(ids[0]).toBe(ids[1]);
  });

  it("loads the next page when there is one", async () => {
    fakeCore();
    const onMore = vi.fn();
    renderFoot(meta({ total: 120, nextCursor: "c1" }), 50, onMore);
    await userEvent.click(screen.getByRole("button", { name: "載入更多" }));
    expect(onMore).toHaveBeenCalledTimes(1);
  });
});

describe("readWholeList", () => {
  it("walks every page and keeps the filters", async () => {
    const core = fakeCore({
      [`GET ${B}/users`]: (call) =>
        call.query.get("cursor") === "c1"
          ? { status: 200, body: { items: [{ id: "u3" }], page: meta({ total: 3 }) } }
          : { status: 200, body: { items: [{ id: "u1" }, { id: "u2" }], page: meta({ total: 3, nextCursor: "c1" }) } },
    });
    const r = await readWholeList<{ id: string }>(`${B}/users?state=active`);
    expect(r.items.map((u) => u.id)).toEqual(["u1", "u2", "u3"]);
    const calls = core.callsTo(`GET ${B}/users`);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.query.get("state") === "active" && c.query.get("limit") === "200")).toBe(true);
  });

  it("stops where Core says the list is capped, and hands the bounds back", async () => {
    const core = fakeCore({
      [`GET ${B}/users`]: {
        status: 200,
        body: { items: [{ id: "u1" }], page: meta({ capped: true, total: 25000, nextCursor: "c1" }) },
      },
    });
    const r = await readWholeList<{ id: string }>(`${B}/users`);
    expect(core.callsTo(`GET ${B}/users`)).toHaveLength(1);
    expect(r.page.capped).toBe(true);
    expect(r.page.total).toBe(25000);
  });

  it("an empty list is an empty array, not null", async () => {
    fakeCore({ [`GET ${B}/users`]: { status: 200, body: { items: null, page: meta({ total: 0 }) } } });
    expect((await readWholeList(`${B}/users`)).items).toEqual([]);
  });
});

describe("background query result", () => {
  const status = (over: Record<string, unknown> = {}) => ({
    jobId: "job_q1",
    list: "nodes",
    query: "sort=name",
    total: 25000,
    stored: 25000,
    truncated: false,
    expiresAt: "2026-12-06T06:00:00Z",
    purged: false,
    job: {},
    items: `${B}/list-queries/job_q1/items`,
    ...over,
  });

  function renderResult(finished = true) {
    // The result sits in the job panel, inside the app's router; its footer navigates.
    const router = createMemoryRouter([{ path: "/", element: <ListQueryResult jobId="job_q1" finished={finished} /> }]);
    render(
      <AppProviders status={{}}>
        <RouterProvider router={router} />
      </AppProviders>,
    );
  }

  it("shows the stored rows with columns taken from the rows, and hidden characters as marks", async () => {
    fakeCore({
      [`GET ${B}/list-queries/job_q1`]: { status: 200, body: status() },
      [`GET ${B}/list-queries/job_q1/items`]: {
        status: 200,
        body: {
          items: [
            { id: "node_1", name: "web‮01", state: "active", tags: ["a"], version: 3 },
            { id: "node_2", name: "db-01", state: "offline", tags: [], version: 1 },
          ],
          page: meta({ limit: 100, queryCap: 100000, total: 25000, nextCursor: "c1" }),
        },
      },
    });
    renderResult();
    const section = await screen.findByRole("region", { name: "查詢結果" });
    expect(
      await within(section).findByText("存了 25,000 筆，符合的共 25,000 筆 · 保留到 2026/12/06 14:00:00"),
    ).toBeInTheDocument();
    const heads = (await within(section).findAllByRole("columnheader")).map((h) => h.textContent);
    // "nodes" has no named columns: they come from the rows.
    expect(heads).toEqual(["name", "state", "id", "version"]);
    expect(within(section).getByText("db-01")).toBeInTheDocument();
    expect(section.textContent).toContain("web⟨U+202E⟩01");
    expect(within(section).getByRole("button", { name: "載入更多" })).toBeInTheDocument();
  });

  it("says when the result was cut at the store's limit", async () => {
    fakeCore({
      [`GET ${B}/list-queries/job_q1`]: {
        status: 200,
        body: status({ total: 250000, stored: 100000, truncated: true }),
      },
      [`GET ${B}/list-queries/job_q1/items`]: {
        status: 200,
        body: { items: [{ id: "n1" }], page: meta({ limit: 100, queryCap: 100000, total: 100000 }) },
      },
    });
    renderResult();
    expect(await screen.findByText(/只存前 100,000 筆/)).toBeInTheDocument();
    expect(screen.getByText(/存了 100,000 筆，符合的共 250,000 筆/)).toBeInTheDocument();
  });

  it("a deleted result says so and reads no rows", async () => {
    const core = fakeCore({ [`GET ${B}/list-queries/job_q1`]: { status: 200, body: status({ purged: true }) } });
    renderResult();
    expect(await screen.findByText(/保留期限已過，結果已經刪除/)).toBeInTheDocument();
    expect(core.callsTo(`GET ${B}/list-queries/job_q1/items`)).toHaveLength(0);
  });

  it("someone else's query says who can see the result, instead of looking broken", async () => {
    const core = fakeCore({ [`GET ${B}/list-queries/job_q1`]: apiError(404, "NOT_FOUND") });
    renderResult();
    expect(await screen.findByText("結果只有送出這個查詢的帳號看得到。")).toBeInTheDocument();
    expect(screen.queryByText("找不到要求的資源。")).toBeNull();
    expect(core.callsTo(`GET ${B}/list-queries/job_q1/items`)).toHaveLength(0);
  });

  it("nothing is read while the job is still running", () => {
    const core = fakeCore();
    renderResult(false);
    expect(core.calls).toHaveLength(0);
  });
});

describe("columnsOf", () => {
  it("uses the named columns of the lists Core runs in the background", () => {
    expect(columnsOf([{ id: "j", requestHash: "x" }], "jobs")).toEqual(["kind", "state", "createdAt", "id"]);
    expect(columnsOf([], "audit")).toEqual(["at", "action", "actorName", "result"]);
  });

  it("otherwise takes them from the rows: naming fields first, no nested values or request identifiers, four", () => {
    expect(
      columnsOf([{ z: 1, requestId: "r", planDigest: "d", id: "a", nested: { x: 1 }, name: "n", a: true, b: "x" }]),
    ).toEqual(["name", "id", "z", "a"]);
    expect(columnsOf([])).toEqual([]);
  });
});

describe("useShownRows (UI-012)", () => {
  function Probe({ rows, filter }: { rows: number[]; filter: string }) {
    const d = useShownRows(rows, filter, 200);
    return (
      <div>
        <span data-testid="n">{d.shown.length}</span>
        {d.more && <button onClick={d.more}>more</button>}
      </div>
    );
  }
  const big = Array.from({ length: 10_000 }, (_, i) => i);

  it("draws ten thousand rows 200 at a time, and starts over when the filters change", async () => {
    const { rerender } = render(<Probe rows={big} filter="a" />);
    expect(screen.getByTestId("n")).toHaveTextContent("200");
    await userEvent.click(screen.getByRole("button", { name: "more" }));
    expect(screen.getByTestId("n")).toHaveTextContent("400");
    rerender(<Probe rows={big} filter="b" />);
    expect(screen.getByTestId("n")).toHaveTextContent("200");
  });

  it("a short list is drawn whole, with nothing more to load", () => {
    render(<Probe rows={[1, 2, 3]} filter="" />);
    expect(screen.getByTestId("n")).toHaveTextContent("3");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("readWholeList can be cancelled", () => {
  it("stops walking pages when the caller aborts", async () => {
    const ctl = new AbortController();
    const core = fakeCore({
      [`GET ${B}/users`]: () => {
        // The caller leaves the page while the first answer is on its way.
        ctl.abort();
        return { status: 200, body: { items: [{ id: "u1" }], page: meta({ total: 500, nextCursor: "c1" }) } };
      },
    });
    await expect(readWholeList(`${B}/users`, ctl.signal)).rejects.toBeDefined();
    expect(core.callsTo(`GET ${B}/users`)).toHaveLength(1);
  });
});
