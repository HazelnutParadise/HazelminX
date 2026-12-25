import type { TFunction } from "i18next";
import type { StatusTone } from "../components/StatusLabel";
import type { Node } from "../nodes/api";
import { packagesApi, type Change, type PackageUpdate, type Plan, type Window } from "./api";

export const FILTERS = ["all", "security", "reboot"] as const;
export type UpdateFilter = (typeof FILTERS)[number];

export const matchesFilter = (u: { security: boolean; reboot: boolean }, f: UpdateFilter) =>
  f === "all" || (f === "security" ? u.security : u.reboot);

export interface HostUpdates {
  node: Node;
  updates: PackageUpdate[];
}

/** One package going from one version to another, and the hosts where it does. */
export interface UpdateGroup {
  key: string;
  name: string;
  current: string | null;
  candidate: string;
  security: boolean;
  reboot: boolean;
  nodes: Node[];
}

/** The same update on several hosts is one row. Security first, then by name. */
export function groupUpdates(hosts: HostUpdates[]): UpdateGroup[] {
  const by = new Map<string, UpdateGroup>();
  for (const { node, updates } of hosts)
    for (const u of updates) {
      const key = `${u.name}\n${u.current ?? ""}\n${u.candidate}`;
      const g = by.get(key);
      if (!g) by.set(key, { key, ...u, nodes: [node] });
      else {
        if (!g.nodes.includes(node)) g.nodes.push(node);
        g.security ||= u.security;
        g.reboot ||= u.reboot;
      }
    }
  return [...by.values()].sort((a, b) => Number(b.security) - Number(a.security) || a.name.localeCompare(b.name));
}

/** What is asked of one host: a part to install now, a part for its maintenance window. */
export interface Work {
  node: Node;
  now?: Change;
  later?: string[];
}

/**
 * The advice for one host: security updates now, and those that need a restart in the maintenance window. A
 * host without a window keeps the latter for the user to decide (`held`).
 */
export function advise({ node, updates }: HostUpdates): { work: Work | null; held: string[] } {
  const names = (reboot: boolean) => [
    ...new Set(updates.filter((u) => u.security && u.reboot === reboot).map((u) => u.name)),
  ];
  const [now, reboot] = [names(false), names(true)];
  const later = node.maintenanceWindow ? reboot : [];
  return {
    work:
      now.length || later.length ? { node, now: now.length ? { op: "upgrade", names: now } : undefined, later } : null,
    held: node.maintenanceWindow ? [] : reboot,
  };
}

const touched = (pl: Plan) => new Set((pl.changes ?? []).map((c) => c.path));

/**
 * Makes the plans for one host. The two parts must not touch the same package: the one put off would no longer
 * be what was approved when its time comes, and the one done now would bring in what was meant to wait. So the
 * later part is worked out first and keeps what it needs; if the rest still reaches into it, all of it waits.
 */
export async function makePlans({ node, now, later = [] }: Work): Promise<Plan[]> {
  if (later.length === 0) return now ? [await packagesApi.plan(node.id, now)] : [];
  const put = await packagesApi.plan(node.id, { op: "upgrade", names: later }, true);
  if (!now || !("names" in now)) return [put];
  const waits = touched(put);
  const names = now.names.filter((n) => !waits.has(n));
  if (names.length === 0) return [put];
  const first = await packagesApi.plan(node.id, { ...now, names });
  if (![...touched(first)].some((n) => waits.has(n))) return [first, put];
  await Promise.allSettled([packagesApi.withdraw(put.id), packagesApi.withdraw(first.id)]);
  return [await packagesApi.plan(node.id, { op: "upgrade", names: [...later, ...names] }, true)];
}

/** A version or address in a plan's changes; the schema leaves its type open. */
export const plain = (v: unknown): string | null => (typeof v === "string" ? v : null);

type Check = NonNullable<Plan["checks"]>[number];
export const findCheck = (pl: Plan, id: string): Check | undefined => (pl.checks ?? []).find((c) => c.id === id);

/** Checks the four answers already give: these are not repeated below them. */
const IN_FACTS = ["restart-needed", "services-known"];
export const notedChecks = (pl: Plan) =>
  (pl.checks ?? []).filter((c) => c.status !== "pass" && !IN_FACTS.includes(c.id));

export const checkText = (c: Check, t: TFunction) => t(`packages.check.${c.id}`, { defaultValue: c.detail ?? c.id });

export interface Counts {
  add: number;
  change: number;
  remove: number;
}
export function counts(pl: Plan): Counts {
  const n = { add: 0, change: 0, remove: 0 };
  for (const c of pl.changes ?? []) if (c.op in n) n[c.op as keyof Counts]++;
  return n;
}

/** Whether the search text is one Core accepts (hostpackages.ValidQuery). */
export function validQuery(q: string): boolean {
  const words = q.trim().split(/\s+/);
  return q.trim().length <= 64 && words.length <= 5 && words.every((w) => /^[A-Za-z0-9][A-Za-z0-9+._-]+$/.test(w));
}

/** protocol.PackageSource.trust. */
export function trustOf(trust: string): { key: string; tone: StatusTone } {
  switch (trust) {
    case "verified":
      return { key: "verified", tone: "ok" };
    case "unverified":
      return { key: "unverified", tone: "danger" };
    case "check_off":
      return { key: "check_off", tone: "warn" };
    case "not_fetched":
      return { key: "not_fetched", tone: "off" };
    default:
      return { key: "other", tone: "warn" };
  }
}

/** "每天 03:00 到 05:00（Asia/Taipei）": the zone only when it is not the one times are shown in. */
export function windowText(w: Window, zone: string, t: TFunction): string {
  const days = [...(w.days ?? [])].sort((a, b) => a - b);
  const when =
    days.length === 7
      ? t("packages.window.daily")
      : days.map((d) => t(`packages.window.day.${d}`)).join(t("nodes.listSeparator"));
  const text = t("packages.window.text", { when, start: w.start, end: w.end });
  return w.timeZone === zone ? text : t("packages.window.inZone", { text, zone: w.timeZone });
}

/** Names of hosts in a sentence. */
export const nodeName = (n: Node) => n.name || n.hostname || n.id;
