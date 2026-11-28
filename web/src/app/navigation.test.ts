import { describe, it, expect } from "vite-plus/test";
import en from "../i18n/locales/en.json";
import zhTW from "../i18n/locales/zh-TW.json";
import { LEGACY_REDIRECTS, NAV_FOOT, NAV_MAIN, NAV_ORDER, PAGES, pageForPath } from "./navigation";

function pick(tree: unknown, key: string): unknown {
  if (typeof tree !== "object" || tree === null) return undefined;
  return (tree as Record<string, unknown>)[key];
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

describe("pageForPath", () => {
  it.each([
    ["/", "home"],
    ["/nodes", "nodes"],
    ["/nodes/abc/files", "nodes"],
    ["/settings/members", "settings"],
    ["/nodesx", undefined],
    ["/unknown", undefined],
  ] as const)("maps %j to %s", (path, expected) => {
    expect(pageForPath(path)).toBe(expected);
  });
});

describe("NAV_ORDER", () => {
  it("has no duplicate entries", () => {
    expect(new Set(NAV_ORDER).size).toBe(NAV_ORDER.length);
  });

  it("contains every page except account security, which lives in the account menu", () => {
    const expected = Object.keys(PAGES)
      .filter((key) => key !== "accountSecurity")
      .sort();
    expect([...NAV_ORDER].sort()).toEqual(expected);
  });

  it("has the nine entries of decision 0037, with 主機's three children, and the footer", () => {
    expect(NAV_MAIN.map((e) => e.page)).toEqual([
      "home",
      "projects",
      "websites",
      "databases",
      "nodes",
      "backups",
      "monitoring",
      "security",
      "activity",
    ]);
    expect(NAV_MAIN.find((e) => e.page === "nodes")?.children).toEqual(["containers", "cron", "updates"]);
    expect(NAV_MAIN.filter((e) => e.children && e.page !== "nodes")).toEqual([]);
    expect(NAV_FOOT).toEqual(["extensions", "settings", "help"]);
  });
});

describe("LEGACY_REDIRECTS", () => {
  it("sends every old direction-B address to a page the sidebar owns", () => {
    for (const old of ["/events", "/jobs", "/iam", "/app-store", "/storage", "/terminal", "/logs", "/analytics"])
      expect(LEGACY_REDIRECTS[old], old).toBeDefined();
    for (const [old, to] of Object.entries(LEGACY_REDIRECTS)) {
      expect(pageForPath(old), old).toBeUndefined();
      expect(pageForPath(to), to).toBeDefined();
    }
  });
});

describe("navigation labels", () => {
  it("has a non-empty nav label for every page in zh-TW and en", () => {
    const keys = Object.keys(PAGES);
    expect(keys.filter((k) => !isNonEmptyString(pick(pick(zhTW, "nav"), k)))).toEqual([]);
    expect(keys.filter((k) => !isNonEmptyString(pick(pick(en, "nav"), k)))).toEqual([]);
  });
});
