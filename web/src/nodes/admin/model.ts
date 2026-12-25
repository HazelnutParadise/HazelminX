import type { Account, AccountGroup, Plan, Process } from "./api";

export const SORTS = ["cpu", "memory"] as const;
export type ProcessSort = (typeof SORTS)[number];

/** The user a process runs as: its name, or the number when the host has no name for it. */
export const userOf = (p: Process): string | null => p.user ?? (p.uid == null ? null : String(p.uid));

/** Processes that match, biggest first. One whose CPU share is not known yet comes after those that are. */
export function listProcesses(all: Process[], q: string, sort: ProcessSort): Process[] {
  const needle = q.trim().toLowerCase();
  const value = (p: Process) => (sort === "cpu" ? (p.cpuPercent ?? -1) : p.memoryBytes);
  return all
    .filter((p) =>
      [p.name, String(p.process.pid), userOf(p), p.unit].some((x) => x != null && x.toLowerCase().includes(needle)),
    )
    .sort((a, b) => value(b) - value(a) || b.memoryBytes - a.memoryBytes || a.process.pid - b.process.pid);
}

/** Ended, and only waiting for its parent to notice. */
const isEnded = (p: Process) => p.state === "Z" || p.state === "X";

/** Key under nodes.processes.why: why nothing can be done to the process. Core and the executor decide again. */
export const processLock = (p: Process): string | null => p.protection ?? (isEnded(p) ? "ended" : null);

export const ACCOUNT_VIEWS = ["people", "system"] as const;
export type AccountView = (typeof ACCOUNT_VIEWS)[number];

/** People and root on one side; accounts of the system, of services and of HazelminX on the other. */
export const viewOf = (a: Account): AccountView => (a.protection && a.protection !== "root" ? "system" : "people");

export function listAccounts(all: Account[], q: string, view: AccountView): Account[] {
  const needle = q.trim().toLowerCase();
  return all
    .filter((a) => viewOf(a) === view && [a.name, a.fullName].some((x) => x.toLowerCase().includes(needle)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** hostaccounts.ownRule: the files HazelminX writes start like this. */
const OWN_RULE = "/etc/sudoers.d/90-hazelminx-";

/** Whether the account can use sudo; null when the host could not say. */
export const canSudo = (a: Account): boolean | null => (a.uid === 0 ? true : a.sudo == null ? null : a.sudo.length > 0);

/** What the menu offers about sudo: give it, take back what HazelminX gave, or neither because it is not ours. */
export function sudoChoice(a: Account): { allow: boolean; why?: "sudoUnknown" | "sudoElsewhere" } {
  if (a.sudo == null) return { allow: true, why: "sudoUnknown" };
  // A rule without a file: this host's sudo does not say where it comes from, so it can be ours.
  if (a.sudo.some((r) => r.file == null || r.file.startsWith(OWN_RULE))) return { allow: false };
  return a.sudo.length > 0 ? { allow: false, why: "sudoElsewhere" } : { allow: true };
}

/** hostaccounts.newName, and the names it keeps for HazelminX. */
export const validNewName = (s: string) =>
  s.length <= 32 && /^[a-z_][a-z0-9_-]*$/.test(s) && !s.startsWith("hazelminx");

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
export const validFullName = (s: string) => Array.from(s).length <= 100 && !/[:,]/.test(s) && !CONTROL.test(s);

/** Key under nodes.accounts.password for what is wrong with a new password (hostaccounts.checkPassword), or null. */
export function passwordProblem(p: string): "short" | "long" | "control" | null {
  if (CONTROL.test(p)) return "control";
  if (Array.from(p).length < 8) return "short";
  return new TextEncoder().encode(p).length > 511 ? "long" : null;
}

export const mainGroup = (a: Account, groups: AccountGroup[]) => groups.find((g) => g.gid === a.gid)?.name;

/** The groups a plan adds and takes away. */
export function groupChanges(pl: Plan): { added: string[]; taken: string[] } {
  const of = (op: string, side: "before" | "after") =>
    (pl.changes ?? []).filter((c) => c.path === "groups" && c.op === op).map((c) => String(c[side]));
  return { added: of("add", "after"), taken: of("remove", "before") };
}
