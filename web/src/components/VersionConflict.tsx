import { Button } from "@cloudflare/kumo/components/button";
import { useTranslation } from "react-i18next";
import type { ApiError } from "../api/client";
import { StatusLabel } from "./StatusLabel";
import { UntrustedName } from "./UntrustedText";
import "./system.css";

function shown(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (Array.isArray(v)) return v.length === 0 ? "—" : v.map((x) => String(x)).join(", ");
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

/**
 * Someone else saved the resource after it was read (VERSION_MISMATCH, T-030). The edit is not sent over
 * theirs: the two versions are put side by side for the fields that differ, and the person chooses between
 * dropping the edit and loading what is saved now to edit that. Core sends `details.current`, `details.yours`
 * and `details.conflictingFields` where it has them; otherwise only the version it holds now is known.
 */
export function VersionConflict({
  error,
  labels = {},
  onDiscard,
  onReload,
  reloading = false,
}: {
  error: ApiError;
  /** Field name → label on this screen; a field without one is shown by its API name. */
  labels?: Record<string, string>;
  /** Drops the edit (closes the dialog, leaves the editor). */
  onDiscard: () => void;
  /** Loads what is saved now into the form. */
  onReload: () => void;
  reloading?: boolean;
}) {
  const { t } = useTranslation();
  const d = error.details as {
    currentVersion?: number;
    current?: Record<string, unknown>;
    yours?: Record<string, unknown>;
    conflictingFields?: string[];
  };
  const yours = d.yours ?? {};
  const current = d.current ?? {};
  // Every field of the edit, the ones that differ first: an edit to a field nobody else touched is shown too,
  // so the person sees all of what loading the current version would drop.
  const differing = new Set(d.conflictingFields ?? []);
  const fields = Object.keys(yours).sort(
    (a, b) => Number(differing.has(b)) - Number(differing.has(a)) || a.localeCompare(b),
  );
  return (
    <div className="hx-conflict" role="alert">
      <StatusLabel tone="warn">{t("conflict.title")}</StatusLabel>
      <p className="hx-note">
        {typeof d.currentVersion === "number" && d.currentVersion > 0
          ? t("conflict.detailVersion", { version: d.currentVersion })
          : t("conflict.detail")}
      </p>
      {fields.length > 0 && (
        <table className="hx-conflict-table">
          <thead>
            <tr>
              <th scope="col">{t("conflict.field")}</th>
              <th scope="col">{t("conflict.yours")}</th>
              <th scope="col">{t("conflict.current")}</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <tr key={f} className={differing.has(f) ? "hx-conflict-diff" : undefined}>
                <th scope="row">
                  {labels[f] ?? <span className="hx-mono">{f}</span>}
                  {differing.has(f) && <span className="hx-conflict-mark"> · {t("conflict.differs")}</span>}
                </th>
                <td>
                  <UntrustedName value={shown(yours[f])} />
                </td>
                <td>{f in current ? <UntrustedName value={shown(current[f])} /> : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="hx-conflict-actions">
        <Button variant="secondary" onClick={onDiscard} disabled={reloading}>
          {t("conflict.discard")}
        </Button>
        <Button variant="primary" onClick={onReload} loading={reloading}>
          {t("conflict.reload")}
        </Button>
      </div>
    </div>
  );
}
