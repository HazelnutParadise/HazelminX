import userEvent from "@testing-library/user-event";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { AppProviders } from "../app/App";
import { routes } from "../app/routes";
import { initI18n } from "../i18n";
import { list, ROLES } from "../nodes/fixtures";
import { apiError, fakeCore } from "../test/fakeCore";
import { tokenFromHash } from "./api";
import { expiryIn, inviteLink, scopeLabel } from "./model";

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
/** Page metadata as Core sends it (api.PageMeta). */
const PAGE = (total: number) => ({
  limit: 200,
  queryCap: 10000,
  timeoutSeconds: 10,
  sort: "username",
  total,
  capped: false,
  timedOut: false,
});
const NOW = "2026-11-29T00:00:00Z";
const me = {
  id: "u1",
  username: "tim",
  displayName: "Tim",
  status: "active",
  version: 1,
  timeZone: "",
  createdAt: NOW,
  updatedAt: NOW,
};
const mei = { ...me, id: "u2", username: "mei", displayName: "" };
const a = (id: string, userId: string, role: string, scope = { kind: "global", id: "*" }) => ({
  id,
  userId,
  role,
  scope,
  createdAt: NOW,
});

function coreAs(role: string, actions: string[]) {
  return fakeCore({
    [`GET ${B}/auth/session`]: {
      status: 200,
      body: { kind: "session", user: me, assignments: [a("a1", "u1", role)], secondFactorEnrollmentRequired: false },
    },
    [`GET ${B}/roles`]: { status: 200, body: role === "owner" ? ROLES : { roles: [{ role, actions }] } },
    [`GET ${B}/nodes`]: { status: 200, body: list([]) },
    [`GET ${B}/projects`]: { status: 200, body: { items: [{ id: "p1", name: "shop" }], page: PAGE(1) } },
    [`GET ${B}/users`]: {
      status: 200,
      body: {
        items: [
          { ...me, assignments: [a("a1", "u1", role)] },
          {
            ...mei,
            status: "disabled",
            assignments: [
              a("a2", "u2", "project_admin", { kind: "project", id: "p1" }),
              a("a3", "u2", "host_operator", { kind: "node", id: "gone" }),
            ],
          },
        ],
        page: PAGE(2),
      },
    },
    [`GET ${B}/invitations`]: {
      status: 200,
      body: {
        invitations: [
          {
            id: "i1",
            label: "Lin",
            grants: [],
            state: "pending",
            createdBy: "u1",
            createdByName: "tim",
            createdAt: NOW,
            expiresAt: "2026-12-02T00:00:00Z",
            sentCount: 1,
            lastSentAt: NOW,
          },
        ],
      },
    },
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

describe("settings › members", () => {
  it("lists accounts with their roles in plain words, where each applies, and pending invitations", async () => {
    coreAs("owner", ["*"]);
    renderAt("/settings/members");
    const table = await screen.findByRole("table");
    const row = (text: string) => within(table).getByText(text).closest("tr")!;
    expect(within(row("Tim")).getByText("你")).toBeInTheDocument();
    expect(within(row("Tim")).getByText("擁有者")).toBeInTheDocument();
    expect(within(row("mei")).getByText("專案管理員")).toBeInTheDocument();
    expect(within(row("mei")).getByText("專案 shop")).toBeInTheDocument();
    // A scope whose target is not in any list is shown by its id, not hidden.
    expect(within(row("mei")).getByText("主機 gone")).toBeInTheDocument();
    expect(within(row("mei")).getByText("已停用")).toBeInTheDocument();
    expect(within(row("Lin")).getByText("邀請還沒接受")).toBeInTheDocument();
    expect(within(row("Lin")).getByText("沒有角色")).toBeInTheDocument();
    expect(within(row("Lin")).getByRole("button", { name: "重寄給 Lin" })).toBeEnabled();
  });

  it("the row's menu holds what can be done to an account; disabling comes last, in red, and never on yourself", async () => {
    coreAs("owner", ["*"]);
    renderAt("/settings/members");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Tim 的更多操作" }));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["改角色", "停用"]);
    expect(items[0]).not.toHaveAttribute("aria-disabled", "true");
    expect(items[1]).toHaveAttribute("aria-disabled", "true");
    expect(items[1]).toHaveAccessibleDescription("不能停用自己的帳號。");
    // Pressing it anyway opens nothing.
    fireEvent.click(items[1]!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    // A disabled account can be enabled again; the entry opens the confirmation, it does not act by itself.
    await user.click(await screen.findByRole("button", { name: "mei 的更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "啟用" }));
    expect(await screen.findByRole("dialog", { name: "啟用 mei" })).toBeInTheDocument();
  });

  it("an account that may only read sees every action locked with the permission it needs", async () => {
    const core = coreAs("platform_admin", ["users:read", "nodes:read"]);
    renderAt("/settings/members");
    const table = await screen.findByRole("table");
    expect(screen.getByRole("button", { name: "邀請：需要 users:write 權限" })).toBeDisabled();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "mei 的更多操作" }));
    const [roles, enable] = await screen.findAllByRole("menuitem");
    expect(roles).toHaveAttribute("aria-disabled", "true");
    expect(roles).toHaveAccessibleDescription("需要 roles:assign 權限");
    expect(enable).toHaveAttribute("aria-disabled", "true");
    expect(enable).toHaveAccessibleDescription("需要 users:write 權限");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Lin 的更多操作" }));
    expect(await screen.findByRole("menuitem", { name: "撤回邀請" })).toHaveAccessibleDescription(
      "需要 users:write 權限",
    );
    await user.keyboard("{Escape}");
    expect(within(table).getByRole("button", { name: "重寄：需要 users:write 權限" })).toBeDisabled();
    expect(core.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("an account without users:read is told so and nothing is requested", async () => {
    const core = coreAs("host_operator", ["nodes:read"]);
    renderAt("/settings/members");
    expect(await screen.findByText("這個帳號不能看成員")).toBeInTheDocument();
    expect(core.callsTo(`GET ${B}/users`)).toHaveLength(0);
  });
});

describe("invitation page", () => {
  it("a link without a token, or one Core refuses, shows the same dead-link page", async () => {
    const core = fakeCore({ [`POST ${B}/invitations/preview`]: apiError(404, "INVITATION_INVALID") });
    renderAt("/invite#not-a-token");
    expect(await screen.findByRole("heading", { level: 1, name: "這條邀請連結不能用了" })).toBeInTheDocument();
    // A fragment that is not an invitation token is never sent anywhere.
    expect(core.calls.filter((c) => c.path.includes("invitations"))).toHaveLength(0);
  });

  it("the token goes to Core in the body, never in an address", async () => {
    const token = "hzi_" + "A".repeat(43);
    const core = fakeCore({
      [`POST ${B}/invitations/preview`]: {
        status: 200,
        body: {
          label: "Lin",
          grants: [{ role: "auditor", scope: { kind: "global", id: "*" } }],
          createdByName: "tim",
          expiresAt: "2026-12-02T00:00:00Z",
        },
      },
    });
    renderAt(`/invite#${token}`);
    expect(await screen.findByText("tim 邀請你（Lin）")).toBeInTheDocument();
    expect(screen.getByText("稽核者 · 全部")).toBeInTheDocument();
    const call = core.callsTo(`POST ${B}/invitations/preview`)[0]!;
    expect(call.body).toEqual({ token });
    expect(core.calls.every((c) => !c.path.includes(token) && !c.query.toString().includes(token))).toBe(true);
  });
});

describe("members model", () => {
  const t = ((k: string, o?: Record<string, unknown>) => (o && "name" in o ? `${k}:${String(o.name)}` : k)) as never;
  it("reads only invitation tokens from the fragment", () => {
    const token = "hzi_" + "a-B_9".repeat(9);
    expect(tokenFromHash("#" + token)).toBe(token);
    for (const bad of [
      "",
      "#",
      "#hzx_" + "a".repeat(43),
      "#hzi_short",
      "#hzi_" + "a".repeat(43) + "<script>",
      "#hzi_" + "a".repeat(300),
      "#/login",
      "#javascript:alert(1)",
    ]) {
      expect(tokenFromHash(bad)).toBeUndefined();
    }
  });
  it("names a scope, falling back to its id", () => {
    const names = { node: new Map([["n1", "hazel-tw-01"]]), project: new Map<string, string>() };
    expect(scopeLabel({ kind: "global", id: "*" }, names, t)).toBe("members.scope.all");
    expect(scopeLabel({ kind: "node", id: "n1" }, names, t)).toBe("members.scope.node:hazel-tw-01");
    expect(scopeLabel({ kind: "project", id: "p9" }, names, t)).toBe("members.scope.project:p9");
  });
  it("builds the expiry and the link from this panel's own origin", () => {
    expect(expiryIn(72, new Date("2026-11-29T00:00:00Z"))).toBe("2026-12-02T00:00:00.000Z");
    expect(inviteLink("/invite#hzi_x", "https://panel.example.test")).toBe("https://panel.example.test/invite#hzi_x");
  });
});
