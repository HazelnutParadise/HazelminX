import { Button } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { DropdownMenu } from "@cloudflare/kumo/components/dropdown";
import { Input } from "@cloudflare/kumo/components/input";
import { DotsThreeIcon, LockIcon } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { isApiError } from "../auth/api";
import { Notice } from "../auth/parts";
import { VersionConflict } from "../components/VersionConflict";
import { usePlatformBlock } from "../shell/platform";
import { projectKeys, projectsApi, type Environment, type Project, type Unit } from "./api";
import { NAME_PATTERN } from "./names";
import { ProjectError } from "./parts";
import { PROJECTS_PATH, projectHref } from "./paths";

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
  const { t } = useTranslation();
  const blocked = usePlatformBlock();
  const locked = allowed === false || !!blocked;
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <button type="button" className="hx-ib hx-ib--line" aria-label={label} title={t("projects.manage.more")}>
            <DotsThreeIcon size={18} aria-hidden="true" />
          </button>
        }
      />
      <DropdownMenu.Content align="end">
        {actions.map((a) => (
          <DropdownMenu.Item key={a.key} disabled={allowed !== true || !!blocked} onClick={() => onAction(a.key)}>
            {locked && <LockIcon size={14} aria-hidden="true" />}
            {a.label}
          </DropdownMenu.Item>
        ))}
        {locked && (
          <div className="hx-menu-note" role="note">
            {blocked ?? need}
          </div>
        )}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

function Frame({
  title,
  children,
  actions,
  onSubmit,
  onClose,
  sticky,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
  onSubmit: () => void;
  onClose: () => void;
  /** The dialog holds input or is working: a click outside does not close it. */
  sticky: boolean;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <Dialog.Root open disablePointerDismissal={sticky} onOpenChange={(o: boolean) => !o && onClose()}>
      <Dialog className="hx-dialog" size="base">
        <Dialog.Title className="hx-dialog-title">{title}</Dialog.Title>
        <form onSubmit={submit}>
          <div className="hx-dialog-body hx-form">{children}</div>
          <div className="hx-dialog-actions">{actions}</div>
        </form>
      </Dialog>
    </Dialog.Root>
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
    <Frame
      title={t("projects.manage.editProject", { name: p.name })}
      sticky={dirty || save.isPending}
      onClose={() => !save.isPending && onClose()}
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
    </Frame>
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
    <Frame
      title={t("projects.manage.editEnv", { name: env.name })}
      sticky={dirty || save.isPending}
      onClose={() => !save.isPending && onClose()}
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
    </Frame>
  );
}

/**
 * A delete confirmed by typing the name of what is deleted (UI-006). `blocker` is why it cannot be deleted
 * yet, known before asking Core; when Core still refuses (something was added meanwhile) its reason is shown.
 */
function DeleteDialog({
  title,
  what,
  name,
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
  name: string;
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
  const [typed, setTyped] = useState("");
  const ok = !blocker && typed === name;
  return (
    <Frame
      title={title}
      sticky={typed !== "" || busy}
      onClose={() => !busy && onClose()}
      onSubmit={() => ok && !busy && onDelete()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("projects.cancel")}
          </Button>
          <Button variant="destructive" type="submit" disabled={!ok} loading={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <p>{what}</p>
      {blocker ? (
        <Notice tone="warn">{blocker}</Notice>
      ) : (
        <Input
          label={t("projects.manage.typeName", { name })}
          value={typed}
          autoComplete="off"
          spellCheck={false}
          className="hx-mono"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTyped(e.target.value)}
        />
      )}
      {isApiError(error, "RESOURCE_REFERENCED") ? (
        <Notice tone="danger">{refusedText}</Notice>
      ) : (
        <ProjectError error={error} />
      )}
    </Frame>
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
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: projectKeys.list });
      void navigate(PROJECTS_PATH);
    },
  });
  return (
    <DeleteDialog
      title={t("projects.manage.deleteProject", { name: p.name })}
      what={t("projects.manage.deleteProjectWhat")}
      name={p.name ?? ""}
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
      name={env.name ?? ""}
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
  return (
    <Frame
      title={t("projects.manage.removeUnit", { name: unit.composeProject })}
      sticky={del.isPending}
      onClose={() => !del.isPending && onClose()}
      onSubmit={() => !del.isPending && del.mutate()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={del.isPending}>
            {t("projects.cancel")}
          </Button>
          <Button variant="destructive" type="submit" loading={del.isPending}>
            {t("projects.manage.removeUnitSubmit")}
          </Button>
        </>
      }
    >
      <p>{t("projects.manage.removeUnitWhat")}</p>
      <Notice tone="info">{t("projects.manage.removeUnitKeeps")}</Notice>
      <SaveError
        error={del.error}
        onDiscard={onClose}
        onReload={() => {
          void qc.invalidateQueries({ queryKey: projectKeys.unit(p.id ?? "", env.id ?? "") });
          onClose();
        }}
      />
    </Frame>
  );
}
