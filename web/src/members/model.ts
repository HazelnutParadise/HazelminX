import type { TFunction } from "i18next";
import type { Assignment, Grant } from "./api";

type ScopeNames = { node: Map<string, string>; project: Map<string, string> };

/** "全部", or the name of the host or project the role is limited to. */
export function scopeLabel(scope: Grant["scope"], names: ScopeNames, t: TFunction): string {
  if (scope.kind === "global") return t("members.scope.all");
  const known =
    scope.kind === "node"
      ? names.node.get(scope.id)
      : scope.kind === "project"
        ? names.project.get(scope.id)
        : undefined;
  return t(`members.scope.${scope.kind}`, { defaultValue: "{{name}}", name: known ?? scope.id });
}

/** One line per role the account holds: the role in plain words and where it applies. */
export function grantLines(
  grants: (Grant | Assignment)[],
  names: ScopeNames,
  t: TFunction,
): { key: string; role: string; scope: string }[] {
  return grants.map((g, i) => ({
    key: "id" in g ? g.id : `${g.role}:${g.scope.kind}:${g.scope.id}:${i}`,
    role: t(`roles.${g.role}`, { defaultValue: g.role }),
    scope: scopeLabel(g.scope, names, t),
  }));
}

/** RFC 3339 time `hours` from `now`. */
export function expiryIn(hours: number, now: Date): string {
  return new Date(now.getTime() + hours * 3_600_000).toISOString();
}

/** The full link the inviter passes on: this panel's own origin plus the path Core returned. */
export function inviteLink(path: string, origin = window.location.origin): string {
  return origin + path;
}
