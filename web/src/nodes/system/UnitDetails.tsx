import { Button } from "@cloudflare/kumo/components/button";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AppDialog } from "../../components/AppDialog";
import { UntrustedName } from "../../components/UntrustedText";
import type { Node } from "../api";
import { Field, NodeError } from "../parts";
import { unitKeys, unitsApi, type HostUnit } from "./api";
import { bootKey, isTimer, shortName } from "./model";
import { ReadFailed, UnitStatus } from "./parts";

function List({ names }: { names: string[] | null | undefined }) {
  const { t } = useTranslation();
  if (!names?.length) return <>{t("nodes.system.none")}</>;
  return (
    <ul className="hx-unit-names">
      {names.map((n) => (
        <li key={n}>
          <UntrustedName className="hx-mono" value={n} />
        </li>
      ))}
    </ul>
  );
}

/** One unit: its state as systemd words it, where its settings come from and what depends on what. */
export function UnitDetails({ node, unit, onClose }: { node: Node; unit: HostUnit; onClose: () => void }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: unitKeys.one(node.id, unit.name),
    queryFn: ({ signal }) => unitsApi.one(node.id, unit.name, signal),
  });
  const u = q.data?.report?.units?.[0] ?? unit;
  const dep = q.data?.report?.dependencies;
  return (
    <AppDialog
      title={shortName(unit.name)}
      onClose={onClose}
      size="lg"
      actions={
        <Button variant="secondary" onClick={onClose}>
          {t("jobs.panel.close")}
        </Button>
      }
    >
      <dl className="hx-fields">
        <Field label={t("nodes.system.col.state")}>
          <UnitStatus unit={u} /> <span className="hx-sub hx-mono">{`${u.activeState} (${u.subState})`}</span>
        </Field>
        <Field label={t("nodes.system.field.description")}>
          <UntrustedName value={u.description || "—"} />
        </Field>
        <Field label={t("nodes.system.col.boot")}>{t(`nodes.system.boot.${bootKey(u)}`)}</Field>
        {isTimer(u) && (
          <>
            <Field label={t("nodes.system.field.nextRun")}>{u.nextRun || "—"}</Field>
            <Field label={t("nodes.system.field.lastRun")}>{u.lastRun || "—"}</Field>
          </>
        )}
        {(u.triggers ?? []).length > 0 && (
          <Field label={t("nodes.system.field.triggers")}>
            <List names={u.triggers} />
          </Field>
        )}
        {(u.triggeredBy ?? []).length > 0 && (
          <Field label={t("nodes.system.field.triggeredBy")}>
            <List names={u.triggeredBy} />
          </Field>
        )}
        {dep && (
          <>
            <Field label={t("nodes.system.field.files")}>
              <List names={[dep.fragmentPath, ...(dep.dropInPaths ?? [])].filter((p): p is string => !!p)} />
            </Field>
            <Field label={t("nodes.system.field.requires")}>
              <List names={dep.requires} />
            </Field>
            <Field label={t("nodes.system.field.requiredBy")}>
              <List names={dep.requiredBy} />
            </Field>
            <Field label={t("nodes.system.field.alsoStops")}>
              <List names={dep.alsoStops} />
            </Field>
          </>
        )}
      </dl>
      {!q.data && !q.isError && <p className="hx-note">{t("nodes.system.reading")}</p>}
      {q.data?.error && <ReadFailed failure={q.data.error} />}
      <NodeError error={q.error} />
    </AppDialog>
  );
}
