import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { jobHref } from "../jobs/paths";
import { isApiError } from "../auth/api";
import { Notice } from "../auth/parts";
import { ActionMenu } from "../components/ActionMenu";
import { AppDialog } from "../components/AppDialog";
import { ConfirmFacts } from "../components/ConfirmFacts";
import { VersionConflict } from "../components/VersionConflict";
import { usePlatformBlock } from "../shell/platform";
import { projectKeys, projectsApi, type Environment, type Project, type Unit } from "./api";
import { NAME_PATTERN } from "./names";
import { ProjectError } from "./parts";
import { PROJECTS_PATH, editHref, projectHref } from "./paths";

export type ManageAction = "edit" | "delete" | "removeUnit";

/**
 * The 「⋯」 menu of a project or an environment (ticket 044.4): rename and describe, remove the Compose unit,
 * delete. Someone who may not change the project sees the entries locked with the reason, not hidden.
 */
export function ManageMenu({
  label,
  actions,
  allowed,
  need,
  onAction,
}: {
  /** Names what the menu is for: "shop 的更多操作". */
  label: string;
  actions: { key: ManageAction; label: string }[];
  allowed: boolean | undefined;
  need: string;
  onAction: (a: ManageAction) => void;
}) {
  const blocked = usePlatformBlock();
  const locked = blocked ?? (allowed === false ? need : null);
  return (
    <ActionMenu
      label={label}
      actions={actions.map((a) => ({
        key: a.key,
        label: a.label,
        danger: a.key !== "edit",
        locked,
        disabled: allowed === undefined,
        onSelect: () => onAction(a.key),
      }))}
    />
  );
}

/** A failed save: the version conflict with its two ways out, or the error in four parts. */
function SaveError({ error, onDiscard, onReload }: { error: unknown; onDiscard: () => void; onReload: () => void }) {
  if (isApiError(error, "VERSION_MISMATCH")) {
    return <VersionConflict error={error} onDiscard={onDiscard} onReload={onReload} />;
  }
  return <ProjectError error={error} />;
}

export function EditProjectDialog({ project: p, onClose }: { project: Project; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(p.name ?? "");
  const [displayName, setDisplayName] = useState(p.displayName ?? "");
  const [description, setDescription] = useState(p.description ?? "");
  const patch = {
    ...(name !== (p.name ?? "") ? { name } : {}),
    ...(displayName.trim() !== (p.displayName ?? "") ? { displayName: displayName.trim() } : {}),
    ...(description.trim() !== (p.description ?? "") ? { description: description.trim() } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  const valid = NAME_PATTERN.test(name);
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: projectKeys.one(p.id ?? "") });
    await qc.invalidateQueries({ queryKey: projectKeys.list });
  };
  const save = useMutation({
    mutationFn: () => projectsApi.update(p.id ?? "", p.version ?? 0, patch),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <AppDialog
      title={t("projects.manage.editProject", { name: p.name })}
      dirty={dirty}
      busy={save.isPending}
      onClose={onClose}
      onSaveAndClose={valid ? () => save.mutate() : undefined}
      onSubmit={() => dirty && valid && !save.isPending && save.mutate()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            {t("projects.cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={!dirty || !valid} loading={save.isPending}>
            {t("projects.manage.save")}
          </Button>
        </>
      }
    >
      <Input
        label={t("projects.create.name")}
        value={name}
        spellCheck={false}
        autoComplete="off"
        className="hx-mono"
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
        description={t("projects.nameRule")}
        error={name !== "" && !valid ? t("projects.nameInvalid") : undefined}
      />
      {name !== (p.name ?? "") && <p className="hx-note">{t("projects.manage.renameKeepsCompose")}</p>}
      <Input
        label={t("projects.create.displayName")}
        value={displayName}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDisplayName(e.target.value)}
      />
      <Input
        label={t("projects.create.description")}
        value={description}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDescription(e.target.value)}
      />
      <SaveError
        error={save.error}
        onDiscard={onClose}
        onReload={() => {
          void refresh();
          onClose();
        }}
      />
    </AppDialog>
  );
}

export function EditEnvironmentDialog({
  project: p,
  env,
  onClose,
}: {
  project: Project;
  env: Environment;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(env.name ?? "");
  const [description, setDescription] = useState(env.description ?? "");
  const patch = {
    ...(name !== (env.name ?? "") ? { name } : {}),
    ...(description.trim() !== (env.description ?? "") ? { description: description.trim() } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  const valid = NAME_PATTERN.test(name);
  const refresh = () => qc.invalidateQueries({ queryKey: projectKeys.environments(p.id ?? "") });
  const save = useMutation({
    mutationFn: () => projectsApi.updateEnvironment(p.id ?? "", env.id ?? "", env.version ?? 0, patch),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <AppDialog
      title={t("projects.manage.editEnv", { name: env.name })}
      dirty={dirty}
      busy={save.isPending}
      onClose={onClose}
      onSaveAndClose={valid ? () => save.mutate() : undefined}
      onSubmit={() => dirty && valid && !save.isPending && save.mutate()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            {t("projects.cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={!dirty || !valid} loading={save.isPending}>
            {t("projects.manage.save")}
          </Button>
        </>
      }
    >
      <Input
        label={t("projects.env.create.name")}
        value={name}
        spellCheck={false}
        autoComplete="off"
        className="hx-mono"
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
        description={t("projects.nameRule")}
        error={name !== "" && !valid ? t("projects.nameInvalid") : undefined}
      />
      {name !== (env.name ?? "") && <p className="hx-note">{t("projects.manage.renameKeepsCompose")}</p>}
      <Input
        label={t("projects.env.create.description")}
        value={description}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDescription(e.target.value)}
      />
      <SaveError
        error={save.error}
        onDiscard={onClose}
        onReload={() => {
          void refresh();
          onClose();
        }}
      />
    </AppDialog>
  );
}

/**
 * Deletes an empty project or environment. Nothing is typed: only what holds nothing can be deleted, and it can
 * be made again (DESIGN.md 確認框的內容). `blocker` is why it cannot be deleted yet, known before asking Core;
 * when Core still refuses (something was added meanwhile) its reason is shown.
 */
function DeleteDialog({
  title,
  what,
  untouched,
  undo,
  blocker,
  busy,
  error,
  refusedText,
  submitLabel,
  onDelete,
  onClose,
}: {
  title: string;
  what: string;
  untouched: string;
  undo: string;
  blocker?: string;
  busy: boolean;
  error: unknown;
  /** The sentence for Core's RESOURCE_REFERENCED. */
  refusedText: string;
  submitLabel: string;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AppDialog
      title={title}
      busy={busy}
      onClose={onClose}
      onSubmit={() => !blocker && !busy && onDelete()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("projects.cancel")}
          </Button>
          <Button variant="destructive" type="submit" disabled={!!blocker} loading={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      {blocker && <Notice tone="warn">{blocker}</Notice>}
      <ConfirmFacts
        changes={what}
        interrupts={t(blocker ? "projects.manage.deleteBlockedInterrupts" : "projects.manage.deleteInterrupts")}
        untouched={untouched}
        undo={undo}
      />
      {isApiError(error, "RESOURCE_REFERENCED") ? (
        <Notice tone="danger">{refusedText}</Notice>
      ) : (
        <ProjectError error={error} />
      )}
    </AppDialog>
  );
}

export function DeleteProjectDialog({
  project: p,
  environments,
  onClose,
}: {
  project: Project;
  /** How many environments the project has now; with any, Core refuses the delete. */
  environments: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const del = useMutation({
    mutationFn: () => projectsApi.remove(p.id ?? "", p.version ?? 0),
    onSuccess: () => {
      // Drop what is cached about the project and the list it was in. The list page would otherwise draw the
      // old rows first, and the deleted project's row would ask Core for its environments (a 404).
      const id = p.id ?? "";
      qc.removeQueries({ queryKey: projectKeys.list });
      qc.removeQueries({ queryKey: projectKeys.one(id) });
      qc.removeQueries({ queryKey: projectKeys.environments(id) });
      void navigate(PROJECTS_PATH);
    },
  });
  return (
    <DeleteDialog
      title={t("projects.manage.deleteProject", { name: p.name })}
      what={t("projects.manage.deleteProjectWhat")}
      untouched={t("projects.manage.deleteProjectUntouched")}
      undo={t("projects.manage.deleteProjectUndo")}
      blocker={environments > 0 ? t("projects.manage.hasEnvironments", { count: environments }) : undefined}
      busy={del.isPending}
      error={del.error}
      refusedText={t("projects.manage.refusedEnvironments")}
      submitLabel={t("projects.manage.deleteSubmit")}
      onDelete={() => del.mutate()}
      onClose={onClose}
    />
  );
}

export function DeleteEnvironmentDialog({
  project: p,
  env,
  hasUnit,
  onClose,
}: {
  project: Project;
  env: Environment;
  /** Whether the environment has a Compose unit; with one, Core refuses the delete. Undefined: not known. */
  hasUnit: boolean | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const del = useMutation({
    mutationFn: () => projectsApi.removeEnvironment(p.id ?? "", env.id ?? "", env.version ?? 0),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: projectKeys.environments(p.id ?? "") });
      void navigate(projectHref(p.id ?? ""));
    },
  });
  return (
    <DeleteDialog
      title={t("projects.manage.deleteEnv", { name: env.name })}
      what={t("projects.manage.deleteEnvWhat")}
      untouched={t("projects.manage.deleteEnvUntouched")}
      undo={t("projects.manage.deleteEnvUndo")}
      blocker={hasUnit ? t("projects.manage.hasUnit") : undefined}
      busy={del.isPending}
      error={del.error}
      refusedText={t("projects.manage.refusedUnit")}
      submitLabel={t("projects.manage.deleteSubmit")}
      onDelete={() => del.mutate()}
      onClose={onClose}
    />
  );
}

/** Removes the Compose unit from HazelminX; says what stays on the host (ticket 044.4). */
export function RemoveUnitDialog({
  project: p,
  env,
  unit,
  onClose,
}: {
  project: Project;
  env: Environment;
  unit: Unit;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const del = useMutation({
    mutationFn: () => projectsApi.removeUnit(p.id ?? "", env.id ?? "", unit.version ?? 0),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: projectKeys.unit(p.id ?? "", env.id ?? "") });
      await qc.invalidateQueries({ queryKey: projectKeys.preview(p.id ?? "", env.id ?? "") });
      onClose();
      void navigate(projectHref(p.id ?? "") + "/" + encodeURIComponent(env.id ?? ""));
    },
  });
  const [typed, setTyped] = useState("");
  const ok = typed === unit.composeProject;
  // Core refuses while a job of the environment is unfinished, and names the jobs.
  const refused = isApiError(del.error, "RESOURCE_REFERENCED") ? del.error.details.ids : undefined;
  const busyJobs = Array.isArray(refused) ? refused.filter((id): id is string => typeof id === "string") : undefined;
  return (
    <AppDialog
      title={t("projects.manage.removeUnit", { name: unit.composeProject })}
      dirty={typed !== ""}
      busy={del.isPending}
      onClose={onClose}
      onSubmit={() => ok && !del.isPending && del.mutate()}
      actions={
        <>
          <Link className="hx-btn-link" to={editHref(p.id ?? "", env.id ?? "")} onClick={onClose}>
            {t("projects.manage.viewCompose")}
          </Link>
          <Button variant="secondary" onClick={onClose} disabled={del.isPending}>
            {t("projects.cancel")}
          </Button>
          <Button variant="destructive" type="submit" disabled={!ok} loading={del.isPending}>
            {t("projects.manage.removeUnitSubmit")}
          </Button>
        </>
      }
    >
      <Notice tone="danger">{t("projects.manage.removeUnitWarn")}</Notice>
      <ConfirmFacts
        changes={t("projects.manage.removeUnitWhat")}
        interrupts={t("projects.manage.removeUnitInterrupts")}
        untouched={t("projects.manage.removeUnitKeeps")}
        undo={t("projects.manage.removeUnitUndo")}
      />
      <Input
        label={t("projects.manage.typeName", { name: unit.composeProject })}
        value={typed}
        autoComplete="off"
        spellCheck={false}
        className="hx-mono"
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTyped(e.target.value)}
      />
      {busyJobs ? (
        <Notice tone="danger">
          {t("projects.manage.refusedJobs")}{" "}
          {busyJobs.map((id) => (
            <Link key={id} className="hx-text-link" to={jobHref(id)}>
              {t("projects.manage.refusedJobsSee")}
            </Link>
          ))}
        </Notice>
      ) : (
        <SaveError
          error={del.error}
          onDiscard={onClose}
          onReload={() => {
            void qc.invalidateQueries({ queryKey: projectKeys.unit(p.id ?? "", env.id ?? "") });
            onClose();
          }}
        />
      )}
    </AppDialog>
  );
}
