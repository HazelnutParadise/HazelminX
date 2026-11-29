import { Button } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { PurposeBadge, PurposeSelect } from "../components/Purpose";
import { purposeOf } from "../lib/purpose";
import { projectKeys, projectsApi, type Environment, type Project } from "./api";
import { ProjectError } from "./parts";

/**
 * The environment's purpose level with the way to change it (ROB-005). The label is the environment's own;
 * what a deployment touches also counts the target host, and is shown with the deployment preview.
 */
export function EnvironmentPurpose({
  project: p,
  env,
  canWrite,
}: {
  project: Project;
  env: Environment;
  canWrite: boolean | undefined;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      {purposeOf(env.purpose) ? (
        <PurposeBadge level={env.purpose} />
      ) : (
        <span className="hx-muted">{t("purpose.unlabelled")}</span>
      )}{" "}
      {canWrite !== false && (
        <Button variant="ghost" className="hx-purpose-set" onClick={() => setOpen(true)}>
          {t("purpose.set")}
        </Button>
      )}
      {open && <PurposeDialog project={p} env={env} onClose={() => setOpen(false)} />}
    </>
  );
}

function PurposeDialog({ project: p, env, onClose }: { project: Project; env: Environment; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [level, setLevel] = useState(env.purpose ?? "");
  const dirty = level !== (env.purpose ?? "");
  const save = useMutation({
    mutationFn: () => projectsApi.updateEnvironment(p.id ?? "", env.id ?? "", env.version ?? 0, { purpose: level }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: projectKeys.environments(p.id ?? "") });
      // The preview carries the effective level.
      await qc.invalidateQueries({ queryKey: projectKeys.preview(p.id ?? "", env.id ?? "") });
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty && !save.isPending) save.mutate();
  };
  return (
    <Dialog.Root
      open
      disablePointerDismissal={dirty || save.isPending}
      onOpenChange={(o: boolean) => !o && !save.isPending && onClose()}
    >
      <Dialog className="hx-dialog" size="base">
        <Dialog.Title className="hx-dialog-title">{t("purpose.setTitle", { name: env.name })}</Dialog.Title>
        <form onSubmit={submit}>
          <div className="hx-dialog-body hx-form">
            <PurposeSelect value={level} onChange={setLevel} disabled={save.isPending} />
            <ProjectError error={save.error} />
          </div>
          <div className="hx-dialog-actions">
            <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
              {t("projects.cancel")}
            </Button>
            <Button variant="primary" type="submit" disabled={!dirty} loading={save.isPending}>
              {t("purpose.save")}
            </Button>
          </div>
        </form>
      </Dialog>
    </Dialog.Root>
  );
}
