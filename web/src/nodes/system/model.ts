import type { TFunction } from "i18next";
import type { StatusTone } from "../../components/StatusPill";
import type { HostUnit, UnitPlan, Verb } from "./api";

export const FILTERS = ["all", "failed", "stopped", "timers"] as const;
export type UnitFilter = (typeof FILTERS)[number];

export const isTimer = (u: { name: string }) => u.name.endsWith(".timer");

/** "nginx.service" is shown as "nginx"; a timer keeps its ending, because its service has the same name. */
export const shortName = (name: string) => name.replace(/\.service$/, "");

export function matchesFilter(u: HostUnit, f: UnitFilter): boolean {
  switch (f) {
    case "failed":
      return u.activeState === "failed";
    case "stopped":
      return u.activeState === "inactive";
    case "timers":
      return isTimer(u);
    default:
      return true;
  }
}

export function matchesText(u: HostUnit, q: string): boolean {
  const needle = q.trim().toLowerCase();
  return !needle || u.name.toLowerCase().includes(needle) || u.description.toLowerCase().includes(needle);
}

/** What needs a look first, then by name. */
export function sortUnits(units: HostUnit[]): HostUnit[] {
  const rank = (u: HostUnit) => (u.activeState === "failed" ? 0 : 1);
  return [...units].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export interface UnitState {
  /** Key under nodes.system.state; a state systemd adds later is shown as it is. */
  key: string;
  /** None for a stopped unit: being stopped is neither good nor bad. */
  tone?: StatusTone;
}

export function unitState(u: HostUnit): UnitState {
  switch (u.activeState) {
    case "active":
      if (isTimer(u)) return { key: "waiting", tone: "ok" };
      return u.subState === "exited" ? { key: "done", tone: "ok" } : { key: "running", tone: "ok" };
    case "failed":
      return { key: "failed", tone: "danger" };
    case "inactive":
      return { key: "stopped" };
    case "activating":
    case "deactivating":
    case "reloading":
      return { key: u.activeState, tone: "info" };
    default:
      return { key: u.activeState, tone: "warn" };
  }
}

const isMasked = (u: HostUnit) => u.loadState === "masked" || u.unitFileState.startsWith("masked");

/** Whether the unit starts at boot, or why that is not a setting of its own. */
export function bootKey(u: HostUnit): "on" | "off" | "masked" | "none" {
  if (isMasked(u)) return "masked";
  if (u.unitFileState.startsWith("enabled")) return "on";
  if (u.unitFileState === "disabled") return "off";
  return "none";
}

export interface VerbChoice {
  verb: Verb;
  /** Key under nodes.system.why: why the unit cannot do it. */
  why?: "cannotStart" | "cannotStop" | "masked" | "cannotReload" | "noBoot";
}

/**
 * The actions a unit's menu holds. What does not fit its state (stopping a stopped unit) is left out; what the
 * unit cannot do at all stays, with the reason (SYS-004). Core and the executor decide again.
 */
export function verbsOf(u: HostUnit): VerbChoice[] {
  const up = ["active", "activating", "reloading"].includes(u.activeState);
  const start = isMasked(u) ? "masked" : u.canStart ? undefined : "cannotStart";
  const out: VerbChoice[] = up
    ? [
        { verb: "restart", why: start ?? (u.canStop ? undefined : "cannotStop") },
        ...(isTimer(u) ? [] : [{ verb: "reload" as const, why: u.canReload ? undefined : ("cannotReload" as const) }]),
        { verb: "stop", why: u.canStop ? undefined : "cannotStop" },
      ]
    : [{ verb: "start", why: start }];
  const boot = bootKey(u);
  out.push(
    boot === "on"
      ? { verb: "disable" }
      : { verb: "enable", why: boot === "masked" ? "masked" : boot === "none" ? "noBoot" : undefined },
  );
  return out;
}

export const interruptsVerb = (v: Verb) => v === "stop" || v === "restart";

/** The other units a plan stops or restarts, by name. */
export const affectedNames = (pl: UnitPlan) => (pl.affected ?? []).map((a) => a.name).sort();

export interface DiffLine {
  op: string;
  path: string;
  /** The line as it stands in the file; absent for one that is not shown because it can hold a password. */
  text?: string;
}

/** The setting-by-setting difference of a settings plan. Its first change is the file itself. */
export function diffLines(pl: UnitPlan): DiffLine[] {
  return (pl.changes ?? []).slice(1).map((c) => {
    const v = c.op === "remove" ? c.before : c.after;
    return { op: c.op, path: c.path, text: c.secret || typeof v !== "string" ? undefined : v };
  });
}

const BACKUP = "backup:";
/** Where the host keeps the settings that were replaced, from the job's evidence. */
export function backupPath(evidence: string[] | null | undefined): string | undefined {
  return (evidence ?? []).find((e) => e.startsWith(BACKUP))?.slice(BACKUP.length);
}

/** Core's sentence for a failed or noted check, or its own text for one added later. */
export function checkText(c: { id: string; detail?: string }, t: TFunction): string {
  return t(`nodes.system.check.${c.id}`, { defaultValue: c.detail ?? c.id });
}

/** A check that did not pass: the plan cannot run. */
export const hasFailed = (pl: UnitPlan | null | undefined) => (pl?.checks ?? []).some((c) => c.status === "failed");
