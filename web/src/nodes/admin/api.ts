/** Processes and accounts of a host (core/internal/api/host_processes.go, host_accounts.go; tickets 023.1, 023.3). */
import { apiFetch } from "../../api/client";
import type { components } from "../../api/schema.gen";
import { ACCOUNT_KIND, PROCESS_KIND } from "../../jobs/paths";

type S = components["schemas"];
export type Process = S["Process"];
export type ProcessReport = S["ProcessReport"];
export type Account = S["Account"];
export type AccountGroup = S["AccountGroup"];
export type AccountReport = S["AccountReport"];
export type Plan = S["Plan"];
export type ReadFailure = S["hostunits.Failure"];
export interface Reply<T> {
  report: T | null;
  error: ReadFailure | null;
}

/** hostprocesses.Params without the node. */
export type ProcessChange = Process["process"] & ({ verb: "terminate" | "kill" } | { verb: "priority"; nice: number });
export type ProcessVerb = ProcessChange["verb"];

/** hostaccounts.Params without the node: what goes with each verb, and the uid for all but a new account. */
export type AccountChange =
  | { verb: "create"; name: string; fullName?: string; shell: string; groups: string[] }
  | { verb: "disable" | "enable"; name: string; uid: number }
  | { verb: "delete"; name: string; uid: number; home?: string }
  | { verb: "groups"; name: string; uid: number; add: string[]; remove: string[] }
  | { verb: "password"; name: string; uid: number; draft: string }
  | { verb: "sudo"; name: string; uid: number; allow: boolean };
export type AccountVerb = AccountChange["verb"];

const BASE = "/management/v1";
const enc = encodeURIComponent;
const node = (id: string) => `${BASE}/nodes/${enc(id)}`;

function createPlan(kind: string, params: object) {
  return apiFetch<{ plan: Plan }>(`${BASE}/change-plans`, { method: "POST", body: { kind, params } }).then(
    (r) => r.plan,
  );
}

export const adminApi = {
  processes: (nodeId: string, signal?: AbortSignal) =>
    apiFetch<Reply<ProcessReport>>(`${node(nodeId)}/processes`, { signal }),
  accounts: (nodeId: string, signal?: AbortSignal) =>
    apiFetch<Reply<AccountReport>>(`${node(nodeId)}/accounts`, { signal }),
  planProcess: (nodeId: string, change: ProcessChange) => createPlan(PROCESS_KIND, { nodeId, ...change }),
  planAccount: (nodeId: string, change: AccountChange) => createPlan(ACCOUNT_KIND, { nodeId, ...change }),
  /** Keeps a new password, encrypted, for a plan: the plan names the draft and never holds the password. */
  passwordDraft: (nodeId: string, name: string, uid: number, password: string) =>
    apiFetch<S["accountPasswordDraftResponse"]>(`${node(nodeId)}/accounts/${enc(name)}/password-drafts`, {
      method: "POST",
      body: { uid, password },
    }),
  withdraw: (planId: string) =>
    apiFetch<unknown>(`${BASE}/change-plans/${enc(planId)}/withdraw`, { method: "POST", body: {} }),
};

export const adminKeys = {
  processes: (nodeId: string) => ["nodes", "processes", nodeId] as const,
  accounts: (nodeId: string) => ["nodes", "accounts", nodeId] as const,
};
