/** Packages of a host and where they come from (core/internal/api/host_packages.go, tickets 021.3, 021.5, 021.6). */
import { apiFetch } from "../api/client";
import type { components } from "../api/schema.gen";
import { PACKAGE_KIND, SOURCE_KIND } from "../jobs/paths";

type S = components["schemas"];
export type PackageUpdate = S["PackageUpdate"];
export type PackageSummary = S["PackageSummary"];
export type PackageSource = S["PackageSource"];
export type UpdatesReply = S["hostPackageUpdatesResponse"];
export type SigningKey = S["SigningKey"];
export type Window = S["Window"];
export type Plan = S["Plan"];
export type ReadFailure = S["hostunits.Failure"];

/** protocol.PackageChange: what is asked for. The host works out what that touches. */
export type Change =
  | { op: "install" | "upgrade" | "remove"; names: string[] }
  | { op: "upgrade_all" }
  | { op: "upgrade_security" };

export interface NewSource {
  name: string;
  url: string;
  suite?: string;
  components?: string[];
  key: string;
}

const BASE = "/management/v1";
const enc = encodeURIComponent;
const packages = (nodeId: string) => `${BASE}/nodes/${enc(nodeId)}/packages`;

function createPlan(kind: string, params: Record<string, unknown>) {
  return apiFetch<{ plan: Plan }>(`${BASE}/change-plans`, { method: "POST", body: { kind, params } }).then(
    (r) => r.plan,
  );
}

export const packagesApi = {
  updates: (nodeId: string, signal?: AbortSignal) => apiFetch<UpdatesReply>(`${packages(nodeId)}/updates`, { signal }),
  search: (nodeId: string, q: string, signal?: AbortSignal) =>
    apiFetch<S["hostPackageSearchResponse"]>(`${packages(nodeId)}/search?${new URLSearchParams({ q }).toString()}`, {
      signal,
    }),
  sources: (nodeId: string, signal?: AbortSignal) =>
    apiFetch<S["hostPackageSourcesResponse"]>(`${packages(nodeId)}/sources`, { signal }),
  /** Reads a signing key from an address or from pasted text, so that its fingerprint is seen before it is trusted. */
  sourceKey: (nodeId: string, body: { url: string } | { key: string }) =>
    apiFetch<SigningKey>(`${packages(nodeId)}/source-key`, { method: "POST", body }),
  /** `later` puts the change off to the host's maintenance window. */
  plan: (nodeId: string, change: Change, later = false) =>
    createPlan(PACKAGE_KIND, { nodeId, change, ...(later ? { when: "window" } : {}) }),
  addSource: (nodeId: string, source: NewSource) => createPlan(SOURCE_KIND, { nodeId, op: "add", ...source }),
  removeSource: (nodeId: string, name: string) => createPlan(SOURCE_KIND, { nodeId, op: "remove", name }),
  withdraw: (planId: string) =>
    apiFetch<{ plan: Plan }>(`${BASE}/change-plans/${enc(planId)}/withdraw`, { method: "POST", body: {} }),
  setWindow: (nodeId: string, version: number, window: Window | null) =>
    apiFetch<S["nodeResponse"]>(`${BASE}/nodes/${enc(nodeId)}/maintenance-window`, {
      method: "PUT",
      body: { window },
      headers: { "If-Match": `"v${version}"` },
    }),
};

export const packageKeys = {
  all: ["packages"] as const,
  node: (nodeId: string) => ["packages", nodeId] as const,
  updates: (nodeId: string) => ["packages", nodeId, "updates"] as const,
  search: (nodeId: string, q: string) => ["packages", nodeId, "search", q] as const,
  sources: (nodeId: string) => ["packages", nodeId, "sources"] as const,
};
