/** systemd services and timers of a host (core/internal/api/host_units.go, tickets 022.2 and 022.3). */
import { apiFetch } from "../../api/client";
import type { components } from "../../api/schema.gen";

type S = components["schemas"];
export type HostUnit = S["HostUnit"];
export type UnitReport = S["UnitReport"];
export type UnitDependencies = S["UnitDependencies"];
export type UnitConfig = S["UnitConfig"];
export type UnitPlan = S["Plan"];
/** Why the host could not be read; the request itself succeeded. */
export type ReadFailure = S["hostunits.Failure"];

/** hostunits.Kind and hostunits.ConfigKind: the two change plans a unit has. */
export const UNIT_KIND = "host.unit";
export const UNIT_CONFIG_KIND = "host.unit-config";

export const VERBS = ["start", "stop", "restart", "reload", "enable", "disable"] as const;
export type Verb = (typeof VERBS)[number];

const BASE = "/management/v1";
const enc = encodeURIComponent;
const units = (nodeId: string) => `${BASE}/nodes/${enc(nodeId)}/units`;

export const unitsApi = {
  list: (nodeId: string, signal?: AbortSignal) =>
    apiFetch<{ report: UnitReport | null; error: ReadFailure | null }>(units(nodeId), { signal }),
  one: (nodeId: string, unit: string, signal?: AbortSignal) =>
    apiFetch<{ report: UnitReport | null; error: ReadFailure | null }>(`${units(nodeId)}/${enc(unit)}`, { signal }),
  config: (nodeId: string, unit: string, signal?: AbortSignal) =>
    apiFetch<{ config: UnitConfig | null; error: ReadFailure | null }>(`${units(nodeId)}/${enc(unit)}/config`, {
      signal,
    }),
  /** Keeps new settings, encrypted, for a plan. `content` null removes HazelminX's file. */
  draft: (nodeId: string, unit: string, expected: string | null, content: string | null) =>
    apiFetch<S["unitConfigDraftResponse"]>(`${units(nodeId)}/${enc(unit)}/config/drafts`, {
      method: "POST",
      body: { expected, content },
    }),
  plan: (nodeId: string, unit: string, verb: Verb) => createPlan(UNIT_KIND, { nodeId, unit, verb }),
  configPlan: (nodeId: string, unit: string, draft: string) =>
    createPlan(UNIT_CONFIG_KIND, { nodeId, unit, draft }),
};

function createPlan(kind: string, params: Record<string, string>) {
  return apiFetch<{ plan: UnitPlan }>(`${BASE}/change-plans`, { method: "POST", body: { kind, params } });
}

export const unitKeys = {
  list: (nodeId: string) => ["nodes", "units", nodeId] as const,
  one: (nodeId: string, unit: string) => ["nodes", "units", nodeId, unit] as const,
  // Outside "nodes": settings can hold passwords, and refreshing the lists must not read them again.
  config: (nodeId: string, unit: string) => ["unit-config", nodeId, unit] as const,
};
