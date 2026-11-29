import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../app/App";
import { initI18n } from "../i18n";
import { setAccountTimeZone } from "../lib/time";
import { apiError, fakeCore } from "../test/fakeCore";
import { CommandSearch } from "./CommandSearch";
import type { SearchResult } from "./searchApi";

const SEARCH = "GET /management/v1/search";

beforeAll(() => {
  initI18n("zh-TW");
  setAccountTimeZone("Asia/Taipei");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const host = (over: Partial<SearchResult> & { connection?: string; maintenance?: boolean } = {}): SearchResult => {
  const { connection = "online", maintenance = false, ...rest } = over;
  return {
    kind: "node",
    id: "node_1",
    title: "shop-host",
    detail: "shop-tw-01.internal",
    status: { state: connection, current: connection === "online", observedAt: "2026-11-29T06:02:09Z" },
    host: { state: "active", maintenance, revocationPending: false, connection },
    ...rest,
  };
};
const answer = (results: SearchResult[], truncated = false) => ({
  status: 200,
  body: { query: "shop", results, truncated },
});

function renderSearch() {
  const router = createMemoryRouter(
    [
      { path: "/", element: <CommandSearch /> },
      { path: "*", element: <CommandSearch /> },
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

async function type(text: string) {
  await userEvent.click(screen.getByRole("button", { name: /搜尋或下指令/ }));
  const input = await screen.findByRole("combobox", { name: "搜尋或下指令" });
  await userEvent.type(input, text);
  return input;
}

describe("⌘K search (UI-004)", () => {
  it("lists the hosts, projects and environments Core answers with, and opens the one chosen", async () => {
    const core = fakeCore({
      [SEARCH]: answer([
        host(),
        { kind: "project", id: "prj_1", title: "shop", detail: "Shop site" },
        { kind: "environment", id: "env_p", projectId: "prj_1", title: "shop / production" },
      ]),
    });
    const router = renderSearch();
    await type("  shop ");
    const hostRow = await screen.findByRole("option", { name: /shop-host/ });
    expect(hostRow).toHaveTextContent("主機 · shop-tw-01.internal");
    expect(hostRow).toHaveTextContent("連線中");
    expect(screen.getByRole("option", { name: /Shop site/ })).toHaveTextContent("專案");
    expect(screen.getByRole("option", { name: /shop \/ production/ })).toHaveTextContent("環境");
    // What was typed is sent trimmed, once.
    expect(core.callsTo(SEARCH)[0]!.query.get("q")).toBe("shop");
    await userEvent.click(screen.getByRole("option", { name: /shop \/ production/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/projects/prj_1/env_p"));
  });

  it("a host that is not answering shows its last state and when it was seen, not a current one", async () => {
    fakeCore({
      [SEARCH]: answer([
        host({ id: "n1", title: "shop-a", connection: "offline" }),
        host({
          id: "n2",
          title: "shop-b",
          connection: "never_connected",
          status: { state: "never_connected", current: false, observedAt: null as unknown as string },
        }),
        host({ id: "n3", title: "shop-c" }),
        host({ id: "n4", title: "shop-d", maintenance: true }),
      ]),
    });
    renderSearch();
    await type("shop");
    const a = await screen.findByRole("option", { name: /shop-a/ });
    expect(a).toHaveTextContent("沒有回應");
    expect(a).toHaveTextContent("上次狀態 · 2026/11/29 14:02:09");
    expect(screen.getByRole("option", { name: /shop-b/ })).toHaveTextContent("還沒收到過狀態");
    const c = screen.getByRole("option", { name: /shop-c/ });
    expect(c).toHaveTextContent("連線中");
    expect(c).not.toHaveTextContent("上次狀態");
    // The host list's rule: maintenance wins over the channel.
    expect(screen.getByRole("option", { name: /shop-d/ })).toHaveTextContent("維護中");
  });

  it("reads the results again while the panel is open, so a changed status is seen", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const core = fakeCore({ [SEARCH]: answer([host()]) });
      renderSearch();
      await type("shop");
      expect(await screen.findByRole("option", { name: /shop-host/ })).toHaveTextContent("連線中");
      core.on(SEARCH, answer([host({ connection: "offline" })]));
      await vi.advanceTimersByTimeAsync(5200);
      await waitFor(() => expect(screen.getByRole("option", { name: /shop-host/ })).toHaveTextContent("沒有回應"));
      expect(core.callsTo(SEARCH).length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("nothing is asked for an empty box, and results leave when the box is emptied", async () => {
    const core = fakeCore({ [SEARCH]: answer([host()]) });
    renderSearch();
    const input = await type("   ");
    await new Promise((r) => setTimeout(r, 350));
    expect(core.callsTo(SEARCH)).toHaveLength(0);
    await userEvent.type(input, "shop");
    await screen.findByRole("option", { name: /shop-host/ });
    await userEvent.clear(input);
    await waitFor(() => expect(screen.queryByRole("option", { name: /shop-host/ })).toBeNull());
    // Page names are still there.
    expect(screen.getByRole("option", { name: /主機/ })).toBeInTheDocument();
  });

  it("when the search fails it says so; page names can still be chosen", async () => {
    fakeCore({ [SEARCH]: apiError(503, "PLATFORM_DEGRADED") });
    renderSearch();
    await type("主機");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("沒有搜尋到資源；頁面名稱照常可以選。");
    expect(screen.getByRole("option", { name: /主機/ })).toBeInTheDocument();
  });

  it("says when more matched than are shown, and draws hidden characters in a name as marks", async () => {
    fakeCore({ [SEARCH]: answer([host({ title: "shop‮host" })], true) });
    renderSearch();
    await type("shop");
    const row = await screen.findByRole("option", { name: /shop/ });
    expect(row.textContent).toContain("shop⟨U+202E⟩host");
    expect(screen.getByText("符合的不只這些 · 多打幾個字縮小範圍")).toBeInTheDocument();
  });

  it("a kind this panel does not know is left out instead of opening nowhere", async () => {
    fakeCore({ [SEARCH]: answer([{ kind: "container", id: "c1", title: "shop-web-1" }, host()]) });
    renderSearch();
    await type("shop");
    await screen.findByRole("option", { name: /shop-host/ });
    expect(within(screen.getByRole("listbox")).queryByText("shop-web-1")).toBeNull();
  });
});
