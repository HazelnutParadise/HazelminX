import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { followAuthorization, type Connection, type Started, type SyncStatus } from "./api";
import { readCallback } from "./callback";
import { authReasonKey, connectionStatus, expiryOf, grantList, renewAction, stateReasonKey, syncView } from "./status";

const NOW = new Date("2026-11-29T12:00:00Z");
const base: Connection = {
  id: "ghc_1",
  name: "tim",
  kind: "pat",
  host: "github.com",
  account: { id: 1, login: "tim", type: "User" },
  tokenType: "fine-grained",
  scopes: [],
  permissions: { contents: "read", metadata: "read" },
  events: [],
  capabilities: {
    repoRead: "yes",
    webhook: "no",
    statusWrite: "no",
    contentsWrite: "no",
    orgAdmin: "no",
    polling: true,
  },
  state: "active",
  ownerUserId: "u1",
  version: 1,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
};
const conn = (over: Partial<Connection>): Connection => ({ ...base, ...over });

describe("connectionStatus", () => {
  it("never shows an expired PAT as usable, even before Core marks it (GH-T15)", () => {
    expect(connectionStatus(conn({ accessExpiresAt: "2026-11-29T11:59:00Z" }), NOW)).toBe("expired");
    expect(connectionStatus(conn({ accessExpiresAt: "2026-12-02T00:00:00Z" }), NOW)).toBe("expiring");
    expect(connectionStatus(conn({ accessExpiresAt: "2027-06-01T00:00:00Z" }), NOW)).toBe("active");
    expect(connectionStatus(conn({}), NOW)).toBe("active");
  });

  it("puts Core's state first", () => {
    expect(connectionStatus(conn({ state: "needs-reauth", accessExpiresAt: "2027-01-01T00:00:00Z" }), NOW)).toBe(
      "needsReauth",
    );
    expect(connectionStatus(conn({ state: "disabled" }), NOW)).toBe("disabled");
  });

  it("judges an App user authorization by its refresh expiry; its token renews by itself", () => {
    const user = conn({
      kind: "app-user",
      accessExpiresAt: "2026-11-29T11:00:00Z",
      refreshExpiresAt: "2027-05-01T00:00:00Z",
    });
    expect(connectionStatus(user, NOW)).toBe("active");
    expect(expiryOf(user)).toBe("2027-05-01T00:00:00Z");
    expect(renewAction(user)).toBe("reauthorize");
    const inst = conn({ kind: "app-installation", accessExpiresAt: "2026-11-29T11:00:00Z" });
    expect(connectionStatus(inst, NOW)).toBe("active");
    expect(expiryOf(inst)).toBeUndefined();
    expect(renewAction(conn({}))).toBe("rotate");
  });
});

describe("reasons", () => {
  it("maps Core's stateReason sentences, keeping unknown ones raw", () => {
    expect(stateReasonKey("token expired")).toBe("github.stateReason.tokenExpired");
    expect(stateReasonKey("GitHub refused the refresh: bad_refresh_token")).toBe("github.stateReason.refreshRefused");
    expect(stateReasonKey("something new")).toBeUndefined();
    expect(stateReasonKey("")).toBeUndefined();
  });

  it("maps details.reason of a refused callback", () => {
    expect(authReasonKey("session-mismatch")).toBe("github.authReason.session-mismatch");
    expect(authReasonKey("installation-mismatch")).toBe("github.authReason.installation-mismatch");
    expect(authReasonKey("brand-new")).toBe("github.authReason.other");
    expect(authReasonKey(undefined)).toBe("github.authReason.other");
  });

  it("lists PAT scopes, otherwise the permissions", () => {
    expect(grantList(conn({ tokenType: "classic", scopes: ["repo"] }))).toEqual(["repo"]);
    expect(grantList(conn({}))).toEqual(["contents:read", "metadata:read"]);
  });
});

describe("syncView", () => {
  const sync = (state: string, complete: boolean): SyncStatus => ({
    connectionId: "ghc_1",
    state,
    complete,
    repositories: 120,
    sources: [],
  });
  it("calls the list complete only when every source finished (GH-T05, GH-T06)", () => {
    expect(syncView(sync("complete", true))).toBe("complete");
    expect(syncView(sync("complete", false))).toBe("partial");
    expect(syncView(sync("partial", false))).toBe("partial");
    expect(syncView(sync("rate-limited", false))).toBe("rateLimited");
    expect(syncView(sync("stale", false))).toBe("stale");
    expect(syncView(sync("syncing", false))).toBe("syncing");
    expect(syncView(sync("never", false))).toBe("never");
    expect(syncView(undefined)).toBe("never");
  });
});

describe("readCallback", () => {
  it("reads what GitHub put on the callback address", () => {
    expect(readCallback("?code=c1&state=s1&installation_id=42&setup_action=install")).toEqual({
      code: "c1",
      state: "s1",
      installationId: 42,
      setupAction: "install",
      error: "",
    });
    expect(readCallback("?error=access_denied&state=s1").error).toBe("access_denied");
    expect(readCallback("?installation_id=abc").installationId).toBe(0);
  });
});

describe("followAuthorization", () => {
  const started = (over: Partial<Started>): Started => ({
    id: "r1",
    purpose: "authorize",
    state: "s1",
    url: "https://github.com/login/oauth/authorize?state=s1",
    method: "GET",
    redirectUri: "https://panel.example/sources/github/callback",
    expiresAt: "2026-11-29T12:10:00Z",
    ...over,
  });
  afterEach(() => vi.restoreAllMocks());

  it("leaves only for github.com", () => {
    expect(() => followAuthorization(started({ url: "https://evil.example/x" }))).toThrow(/refusing/);
    expect(() => followAuthorization(started({ url: "http://github.com/x" }))).toThrow(/refusing/);
    expect(() => followAuthorization(started({ url: "https://github.com.evil.example/x" }))).toThrow(/refusing/);
  });

  it("posts the manifest as a form field", () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
    followAuthorization(
      started({
        purpose: "manifest",
        method: "POST",
        url: "https://github.com/settings/apps/new?state=s1",
        manifest: { name: "hzx" },
      }),
    );
    expect(submit).toHaveBeenCalledOnce();
    const form = document.querySelector("form[action='https://github.com/settings/apps/new?state=s1']")!;
    expect(form.getAttribute("method")).toBe("POST");
    expect(form.querySelector("input[name=manifest]")).toHaveValue(JSON.stringify({ name: "hzx" }));
  });
});
