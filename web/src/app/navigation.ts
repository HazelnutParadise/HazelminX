import type { Icon } from "@phosphor-icons/react";
import {
  ActivityIcon,
  CubeIcon,
  DatabaseIcon,
  FloppyDiskIcon,
  GearSixIcon,
  GlobeIcon,
  HardDrivesIcon,
  HouseIcon,
  LockKeyIcon,
  PulseIcon,
  QuestionIcon,
  ShieldCheckIcon,
  SquaresFourIcon,
  StackIcon,
  ArrowsClockwiseIcon,
  ClockIcon,
} from "@phosphor-icons/react";

/**
 * Every page of the shell (decision 0037, design/redesign/ia.md). One entry per page; the sidebar, the mobile
 * chip bar, the router and the page titles all read this list. `key` doubles as the i18n key under `nav.*`.
 */
export interface PageDef {
  key: PageKey;
  path: string;
  icon: Icon;
  /** Shows a count badge in the sidebar when the shell has a value for it. */
  counter?: "attention";
}

export type PageKey =
  | "home"
  | "projects"
  | "websites"
  | "databases"
  | "nodes"
  | "containers"
  | "cron"
  | "updates"
  | "backups"
  | "monitoring"
  | "security"
  | "activity"
  | "extensions"
  | "settings"
  | "help"
  | "accountSecurity";

export const PAGES: Record<PageKey, PageDef> = {
  home: { key: "home", path: "/", icon: HouseIcon },
  projects: { key: "projects", path: "/projects", icon: StackIcon },
  websites: { key: "websites", path: "/websites", icon: GlobeIcon },
  databases: { key: "databases", path: "/databases", icon: DatabaseIcon },
  nodes: { key: "nodes", path: "/nodes", icon: HardDrivesIcon },
  containers: { key: "containers", path: "/containers", icon: CubeIcon },
  cron: { key: "cron", path: "/cron", icon: ClockIcon },
  updates: { key: "updates", path: "/updates", icon: ArrowsClockwiseIcon },
  backups: { key: "backups", path: "/backups", icon: FloppyDiskIcon },
  monitoring: { key: "monitoring", path: "/monitoring", icon: PulseIcon, counter: "attention" },
  security: { key: "security", path: "/security", icon: ShieldCheckIcon },
  activity: { key: "activity", path: "/activity", icon: ActivityIcon },
  extensions: { key: "extensions", path: "/extensions", icon: SquaresFourIcon },
  settings: { key: "settings", path: "/settings", icon: GearSixIcon },
  help: { key: "help", path: "/help", icon: QuestionIcon },
  accountSecurity: { key: "accountSecurity", path: "/account/security", icon: LockKeyIcon },
};

/**
 * The nine sidebar entries in order; only 主機 has children (容器、排程、更新), drawn indented without icons.
 * `first` starts a group, set off by a gap: 首頁, what I put here, the machines it runs on, what keeps it safe.
 */
export const NAV_MAIN: { page: PageKey; first?: boolean; children?: PageKey[] }[] = [
  { page: "home" },
  { page: "projects", first: true },
  { page: "websites" },
  { page: "databases" },
  { page: "nodes", first: true, children: ["containers", "cron", "updates"] },
  { page: "backups", first: true },
  { page: "monitoring" },
  { page: "security" },
  { page: "activity" },
];

/** Pinned to the bottom of the sidebar. */
export const NAV_FOOT: PageKey[] = ["extensions", "settings", "help"];

/** Every sidebar entry in display order; the phone chip bar shows the same list. */
export const NAV_ORDER: PageKey[] = [...NAV_MAIN.flatMap((e) => [e.page, ...(e.children ?? [])]), ...NAV_FOOT];

/**
 * Old direction-B addresses and where they live now (decision 0037 mapping table). The router redirects them
 * so bookmarks keep working.
 */
export const LEGACY_REDIRECTS: Record<string, string> = {
  "/events": "/monitoring",
  "/jobs": "/activity",
  "/iam": "/settings/members",
  "/app-store": "/projects",
  "/storage": "/backups",
  "/terminal": "/nodes",
  "/logs": "/monitoring/logs",
  "/analytics": "/websites",
  "/kubernetes": "/extensions",
  "/ai": "/extensions",
  "/api-proxy": "/extensions",
};

/** The sidebar entry that owns a pathname: exact match for "/", otherwise the longest path prefix. */
export function pageForPath(pathname: string): PageKey | undefined {
  if (pathname === "/") return "home";
  let best: PageDef | undefined;
  for (const p of Object.values(PAGES)) {
    if (p.path === "/") continue;
    if ((pathname === p.path || pathname.startsWith(p.path + "/")) && (!best || p.path.length > best.path.length)) {
      best = p;
    }
  }
  return best?.key;
}
