import { stateTone } from "../jobs/model";
import { PowerDialog } from "./PowerDialog";
import { AppDialog } from "../components/AppDialog";
import { ConfirmDetails, ConfirmFacts } from "../components/ConfirmFacts";
import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { jobHref } from "../jobs/paths";
import { isApiError } from "../auth/api";
import type { ApiError } from "../api/client";
import { PurposeSelect } from "../components/Purpose";
import { VersionConflict } from "../components/VersionConflict";
import { StatusLabel } from "../components/StatusLabel";
import { nodeKeys, nodesApi, NODE_STATE, REMOVAL_MODES, type AffectedJob, type Node, type RemovalMode } from "./api";
import { NodeError } from "./parts";
import { at, parseTags, type NodeAction } from "./status";

export type { NodeAction };

function nameOf(n: Node): string {
  return n.name || n.hostname || n.id;
}

/** Refreshes every host list and this host after a change. */
function useRefresh() {
  const client = useQueryClient();
  return (n?: Node) => {
    if (n) client.setQueryData(nodeKeys.one(n.id), { node: n });
    return client.invalidateQueries({ queryKey: nodeKeys.all });
  };
}

/** Renders the dialog for `action`, or nothing. */
export function NodeActionDialog({
  node,
  action,
  onClose,
}: {
  node: Node;
  action: NodeAction | null;
  onClose: () => void;
}) {
  // A confirmation can offer a safer action instead (maintenance instead of revoking): it opens in its place.
  const [instead, setInstead] = useState<NodeAction | null>(null);
  const shown = instead ?? action;
  switch (shown) {
    case "edit":
      return <EditDialog node={node} onClose={onClose} />;
    case "maintenanceOn":
      return <MaintenanceOnDialog node={node} onClose={onClose} />;
    case "maintenanceOff":
      return <MaintenanceOffDialog node={node} onClose={onClose} />;
    case "rotate":
      return <RotateDialog node={node} onClose={onClose} />;
    case "reboot":
    case "poweroff":
      return (
        <PowerDialog key={shown} node={node} mode={shown} onReboot={() => setInstead("reboot")} onClose={onClose} />
      );
    case "revoke":
      return <RevokeDialog node={node} onMaintenance={() => setInstead("maintenanceOn")} onClose={onClose} />;
    case "remove":
      return <RemoveDialog node={node} onClose={onClose} />;
    default:
      return null;
  }
}

function EditDialog({ node, onClose }: { node: Node; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const [base, setBase] = useState(node);
  const [name, setName] = useState(node.name);
  const [tags, setTags] = useState((node.tags ?? []).join(", "));
  const [group, setGroup] = useState(node.group);
  const [level, setLevel] = useState(node.purpose ?? "");
  const patch = {
    ...(name.trim() !== base.name ? { name: name.trim() } : {}),
    ...(parseTags(tags).join("\n") !== (base.tags ?? []).join("\n") ? { tags: parseTags(tags) } : {}),
    ...(group.trim() !== base.group ? { group: group.trim() } : {}),
    ...(level !== (base.purpose ?? "") ? { purpose: level } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  const save = useMutation({
    mutationFn: () => nodesApi.update(base.id, base.version, patch),
    onSuccess: async (r) => {
      await refresh(r.node);
      onClose();
    },
  });
  const conflict = isApiError(save.error, "VERSION_MISMATCH");
  const reload = useMutation({
    mutationFn: () => nodesApi.get(base.id),
    onSuccess: (r) => {
      setBase(r.node);
      setName(r.node.name);
      setTags((r.node.tags ?? []).join(", "));
      setGroup(r.node.group);
      setLevel(r.node.purpose ?? "");
      save.reset();
      void refresh(r.node);
    },
  });
  return (
    <AppDialog
      title={t("nodes.edit.title", { name: nameOf(base) })}
      onClose={onClose}
      dirty={dirty}
      busy={save.isPending}
      onSaveAndClose={() => save.mutate()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => save.mutate()}
            disabled={!dirty || !name.trim() || save.isPending || conflict}
          >
            {t("nodes.edit.save")}
          </Button>
        </>
      }
    >
      <form
        className="hx-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && name.trim() && !conflict) save.mutate();
        }}
      >
        <Input
          label={t("nodes.fields.name")}
          value={name}
          required
          autoFocus
          spellCheck={false}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
        />
        <Input
          label={t("nodes.fields.tags")}
          description={t("nodes.fields.tagsHint")}
          value={tags}
          spellCheck={false}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTags(e.target.value)}
        />
        <Input
          label={t("nodes.fields.group")}
          value={group}
          spellCheck={false}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setGroup(e.target.value)}
        />
        <PurposeSelect value={level} onChange={setLevel} />
        <button type="submit" hidden />
      </form>
      {conflict ? (
        <div className="hx-dialog-conflict">
          <VersionConflict
            error={save.error as ApiError}
            labels={{
              name: t("nodes.fields.name"),
              tags: t("nodes.fields.tags"),
              group: t("nodes.fields.group"),
              purpose: t("purpose.label"),
            }}
            onDiscard={onClose}
            onReload={() => reload.mutate()}
            reloading={reload.isPending}
          />
          <NodeError error={reload.error} />
        </div>
      ) : (
        <NodeError error={save.error} />
      )}
    </AppDialog>
  );
}

function JobList({ jobs }: { jobs: AffectedJob[] }) {
  const { t } = useTranslation();
  if (jobs.length === 0) return <p className="hx-muted">{t("nodes.maintenance.noJobs")}</p>;
  return (
    <ul className="hx-job-list" aria-label={t("nodes.maintenance.jobs")}>
      {jobs.map((j) => (
        <li key={j.id}>
          <Link to={jobHref(j.id)} className="hx-mono">
            {j.kind}
          </Link>
          <StatusLabel tone={stateTone(j.state)}>
            {t(`nodes.jobState.${j.state}`, { defaultValue: j.state })}
          </StatusLabel>
          <span className="hx-sub hx-mono">{j.id}</span>
        </li>
      ))}
    </ul>
  );
}

function MaintenanceOnDialog({ node, onClose }: { node: Node; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const [reason, setReason] = useState("");
  const [jobs, setJobs] = useState<AffectedJob[] | null>(null);
  const start = useMutation({
    mutationFn: () => nodesApi.maintenance(node.id, true, reason.trim()),
    onSuccess: async (r) => {
      setJobs(r.affectedJobs ?? []);
      await refresh(r.node);
    },
  });
  const name = nameOf(node);
  if (jobs) {
    return (
      <AppDialog
        title={t("nodes.maintenance.startedTitle", { name })}
        onClose={onClose}
        actions={
          <Button variant="primary" onClick={onClose}>
            {t("nodes.done")}
          </Button>
        }
      >
        <p>{t("nodes.maintenance.started")}</p>
        <h3 className="hx-dialog-h3">{t("nodes.maintenance.jobsCount", { count: jobs.length })}</h3>
        <JobList jobs={jobs} />
      </AppDialog>
    );
  }
  return (
    <AppDialog
      title={t("nodes.maintenance.startTitle", { name })}
      onClose={onClose}
      dirty={reason.trim() !== ""}
      busy={start.isPending}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={start.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button variant="primary" onClick={() => start.mutate()} disabled={start.isPending}>
            {t("nodes.maintenance.start", { name })}
          </Button>
        </>
      }
    >
      <ConfirmFacts
        changes={
          <>
            <div>{t("nodes.maintenance.effectNew")}</div>
            <div>{t("nodes.maintenance.effectBar")}</div>
          </>
        }
        interrupts={t("nodes.maintenance.effectRunning")}
        untouched={t("nodes.maintenance.untouched")}
        undo={t("nodes.maintenance.undo")}
      />
      <Input
        label={t("nodes.maintenance.reason")}
        value={reason}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setReason(e.target.value)}
      />
      <NodeError error={start.error} />
    </AppDialog>
  );
}

function MaintenanceOffDialog({ node, onClose }: { node: Node; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const end = useMutation({
    mutationFn: () => nodesApi.maintenance(node.id, false, ""),
    onSuccess: async (r) => {
      await refresh(r.node);
      onClose();
    },
  });
  const name = nameOf(node);
  return (
    <AppDialog
      title={t("nodes.maintenance.endTitle", { name })}
      onClose={onClose}
      busy={end.isPending}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={end.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button variant="primary" onClick={() => end.mutate()} disabled={end.isPending}>
            {t("nodes.maintenance.end", { name })}
          </Button>
        </>
      }
    >
      <ConfirmFacts
        changes={
          <>
            <div>{t("nodes.maintenance.endEffectReconnect")}</div>
            <div>{t("nodes.maintenance.endEffectRecheck")}</div>
          </>
        }
        interrupts={t("nodes.maintenance.endInterrupts")}
        untouched={t("nodes.maintenance.untouched")}
        undo={t("nodes.maintenance.endUndo")}
      />
      <NodeError error={end.error} />
    </AppDialog>
  );
}

function RotateDialog({ node, onClose }: { node: Node; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const rotate = useMutation({
    mutationFn: () => nodesApi.rotate(node.id),
    onSuccess: async (r) => {
      await refresh(r.node);
      onClose();
    },
  });
  const name = nameOf(node);
  const online = node.connection.state === "online";
  return (
    <AppDialog
      title={t("nodes.rotate.title", { name })}
      onClose={onClose}
      busy={rotate.isPending}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={rotate.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button variant="primary" onClick={() => rotate.mutate()} disabled={rotate.isPending}>
            {t("nodes.rotate.confirm", { name })}
          </Button>
        </>
      }
    >
      <ConfirmFacts
        changes={
          <>
            <div>{t("nodes.rotate.changes")}</div>
            <div>{online ? t("nodes.rotate.effectOnline") : t("nodes.rotate.effectOffline")}</div>
          </>
        }
        interrupts={t("nodes.rotate.effectBoth")}
        untouched={t("nodes.rotate.untouched")}
        undo={t("nodes.rotate.undo")}
      />
      <ConfirmDetails hint={t("nodes.rotate.detailsHint")}>
        <p>
          {t("nodes.rotate.effectCurrent", { serial: node.certificate.serial, date: at(node.certificate.notAfter) })}
        </p>
      </ConfirmDetails>
      <NodeError error={rotate.error} />
    </AppDialog>
  );
}

function RevokeDialog({
  node,
  onMaintenance,
  onClose,
}: {
  node: Node;
  onMaintenance: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const name = nameOf(node);
  const revoke = useMutation({
    mutationFn: () => nodesApi.revoke(node.id, reason.trim()),
    onSuccess: async (r) => {
      await refresh(r.node);
      onClose();
    },
  });
  const matches = typed.trim() === name;
  // A connected host is cut off now; any other host only hears of it when it next connects.
  const online = node.connection.state === "online";
  return (
    <AppDialog
      title={t("nodes.revoke.title", { name })}
      onClose={onClose}
      dirty={typed !== "" || reason !== ""}
      busy={revoke.isPending}
      actions={
        <>
          {!node.maintenance?.enabled && (
            <Button variant="secondary" onClick={onMaintenance} disabled={revoke.isPending}>
              {t("nodes.revoke.maintenanceInstead")}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} disabled={revoke.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button variant="destructive" onClick={() => revoke.mutate()} disabled={!matches || revoke.isPending}>
            {t("nodes.revoke.confirm", { name })}
          </Button>
        </>
      }
    >
      <ConfirmFacts
        changes={
          <>
            <div>{t("nodes.revoke.changes")}</div>
            <div>{t("nodes.revoke.effectJobs")}</div>
          </>
        }
        interrupts={online ? t("nodes.revoke.effectSession") : t("nodes.revoke.effectOffline")}
        untouched={t("nodes.revoke.untouched")}
        undo={t("nodes.revoke.effectKey")}
      />
      <Input
        label={t("nodes.revoke.reason")}
        value={reason}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setReason(e.target.value)}
      />
      <Input
        label={t("nodes.revoke.typeName", { name })}
        value={typed}
        autoComplete="off"
        spellCheck={false}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTyped(e.target.value)}
      />
      <NodeError error={revoke.error} />
    </AppDialog>
  );
}

/** Which ticket brings each removal mode Core does not offer yet (POST /remove answers NOT_AVAILABLE). */
const MODE_TICKET: Record<Exclude<RemovalMode, "unmanage">, string[]> = {
  "remove-agent": ["037"],
  "remove-cluster-node": ["043", "087"],
  "delete-workloads": ["040", "044", "052"],
};

function RemoveDialog({ node, onClose }: { node: Node; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const [mode, setMode] = useState<RemovalMode>("unmanage");
  const name = nameOf(node);
  const remove = useMutation({
    mutationFn: () => nodesApi.remove(node.id, mode),
    onSuccess: async (r) => {
      await refresh(r.node);
      onClose();
    },
  });
  return (
    <AppDialog
      title={t("nodes.remove.title", { name })}
      onClose={onClose}
      busy={remove.isPending}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={remove.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button variant="destructive" onClick={() => remove.mutate()} disabled={remove.isPending}>
            {t("nodes.remove.confirm", { name })}
          </Button>
        </>
      }
    >
      <ConfirmFacts
        changes={t("nodes.remove.unmanageEffect")}
        interrupts={t("nodes.remove.interrupts")}
        untouched={t("nodes.remove.untouched")}
        undo={
          node.state === NODE_STATE.revoked || node.state === NODE_STATE.conflict
            ? t("nodes.remove.undoRetired")
            : t("nodes.remove.undo")
        }
      />
      <fieldset className="hx-choices">
        <legend className="hx-visually-hidden">{t("nodes.remove.how")}</legend>
        {REMOVAL_MODES.map((m) => {
          const available = m === "unmanage";
          const id = `hx-remove-${m}`;
          return (
            <label key={m} htmlFor={id} className="hx-choice">
              <input
                id={id}
                type="radio"
                name="hx-remove-mode"
                value={m}
                checked={mode === m}
                disabled={!available}
                aria-describedby={available ? undefined : `${id}-note`}
                onChange={() => setMode(m)}
              />
              <span className="hx-choice-mark" aria-hidden="true" />
              <span className="hx-choice-text">
                <strong>{t(`nodes.remove.mode.${m}`)}</strong>
                {!available && (
                  <span id={`${id}-note`} className="hx-sub">
                    {t("nodes.remove.unavailable", {
                      ticket: MODE_TICKET[m as Exclude<RemovalMode, "unmanage">].join(t("nodes.listSeparator")),
                    })}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </fieldset>
      <NodeError error={remove.error} />
    </AppDialog>
  );
}
