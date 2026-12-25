import { Button } from "@cloudflare/kumo/components/button";
import { Input, InputArea } from "@cloudflare/kumo/components/input";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { jobHref } from "../jobs/paths";
import { AppDialog } from "../components/AppDialog";
import { ConfirmFacts } from "../components/ConfirmFacts";
import { StatusLabel } from "../components/StatusLabel";
import { UntrustedName } from "../components/UntrustedText";
import type { Node } from "../nodes/api";
import { NodeError } from "../nodes/parts";
import { at } from "../nodes/status";
import { useMayApprove, useRunPlan, useStepFocus } from "../nodes/system/hooks";
import { hasFailed } from "../nodes/system/model";
import { RunError } from "../nodes/system/plan";
import { WaitsForOwner } from "./ChangeDialog";
import { packageKeys, packagesApi, type Plan, type SigningKey } from "./api";
import { checkText, nodeName, notedChecks, plain } from "./model";

const values = (pl: Plan, path: string) =>
  (pl.changes ?? []).filter((c) => c.path === path).map((c) => plain(c.after) ?? plain(c.before) ?? "");

/** What a source plan does, its fingerprints first: whoever approves it trusts that key as root. */
function SourceReview({ node, plan, keys }: { node: Node; plan: Plan; keys?: SigningKey["keys"] }) {
  const { t } = useTranslation();
  const adds = (plan.params as { op?: string }).op !== "remove";
  const name = (plan.params as { name?: string }).name ?? "";
  const prints = values(plan, "signing-key");
  return (
    <>
      <ConfirmFacts
        changes={
          <>
            <div>{t(adds ? "packages.source.adds" : "packages.source.removes", { name, host: nodeName(node) })}</div>
            {values(plan, "address").map((v) => (
              <UntrustedName key={v} className="hx-mono" value={v} />
            ))}
          </>
        }
        interrupts={t("packages.interruptNone")}
        untouched={t(adds ? "packages.source.untouchedAdd" : "packages.source.untouchedRemove")}
        undo={t(adds ? "packages.source.undoAdd" : "packages.source.undoRemove")}
      />
      {prints.length > 0 && (
        <div>
          <h3 className="hx-dialog-h3">{t("packages.source.prints")}</h3>
          <p className="hx-note">{t("packages.source.compare")}</p>
          <ul className="hx-pkg-steps">
            {prints.map((f) => {
              const k = keys?.find((x) => x.fingerprint === f);
              return (
                <li key={f}>
                  <span className="hx-mono hx-pkg-print">{f.match(/.{1,4}/g)?.join(" ")}</span>
                  {k && (
                    <span className="hx-sub">
                      <UntrustedName value={(k.users ?? []).join(", ")} />{" "}
                      {k.expiresAt ? t("packages.source.until", { time: at(k.expiresAt) }) : t("packages.source.noEnd")}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <ul className="hx-job-list hx-unit-checks" aria-label={t("nodes.power.checks")}>
        {notedChecks(plan).map((c) => (
          <li key={c.id}>
            <StatusLabel tone={c.status === "warning" ? "warn" : "danger"}>
              {t(`nodes.system.checkStatus.${c.status}`)}
            </StatusLabel>
            <span>{checkText(c, t)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Reviews and runs one source plan: removing a source HazelminX added, or a plan opened from the approvals. */
export function SourcePlanDialog({
  node,
  remove,
  initial,
  keys,
  onBack,
  onClose,
}: {
  node: Node;
  /** The name of the source to remove; the plan is made when the dialog opens. */
  remove?: string;
  initial?: Plan;
  keys?: SigningKey["keys"];
  /** Back to the form the plan was made from. The caller withdraws the plan. */
  onBack?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  const made = useQuery({
    queryKey: ["package-plans", id],
    queryFn: async () => {
      const pl = await packagesApi.removeSource(node.id, remove!);
      if (closed.current) void packagesApi.withdraw(pl.id).catch(() => undefined);
      return pl;
    },
    enabled: !initial && !!remove,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const plan = initial ?? made.data;
  const [jobId, setJobId] = useState<string | null>(null);
  const run = useRunPlan((job) => {
    setJobId(job);
    void client.invalidateQueries({ queryKey: packageKeys.node(node.id) });
  });
  const mayApprove = useMayApprove(plan);
  const adds = (plan?.params as { op?: string } | undefined)?.op === "add";
  const name = (plan?.params as { name?: string } | undefined)?.name ?? remove ?? "";
  const body = useStepFocus(jobId ? "sent" : "confirm");
  const close = () => {
    if (made.data && mayApprove && !jobId && !run.isPending)
      void packagesApi.withdraw(made.data.id).catch(() => undefined);
    onClose();
  };
  const title = jobId
    ? t("packages.sentTitle")
    : t(adds ? "packages.source.addTitle" : "packages.source.removeTitle", { name });
  return (
    <AppDialog
      title={title}
      onClose={close}
      busy={run.isPending}
      actions={
        jobId || !mayApprove ? (
          <Button variant="primary" onClick={close}>
            {t("nodes.done")}
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onBack ?? close} disabled={run.isPending}>
              {t(onBack ? "nodes.system.settings.back" : "nodes.cancel")}
            </Button>
            <Button
              variant={adds ? "primary" : "destructive"}
              disabled={!plan || hasFailed(plan) || run.isPending}
              loading={run.isPending}
              onClick={() => plan && run.mutate(plan)}
            >
              {t(adds ? "packages.source.add" : "packages.verb.remove")}
            </Button>
          </>
        )
      }
    >
      <div ref={body} tabIndex={-1} role="group" className="hx-dialog-step" aria-label={title}>
        {jobId ? (
          <>
            <p>{t(adds ? "packages.source.sentAdd" : "packages.source.sentRemove")}</p>
            <p>
              <Link className="hx-text-link" to={jobHref(jobId)}>
                {t("nodes.power.followJob")}
              </Link>
            </p>
          </>
        ) : plan ? (
          <>
            <SourceReview node={node} plan={plan} keys={keys} />
            {!mayApprove && <WaitsForOwner />}
            <RunError error={run.error} />
          </>
        ) : made.isError ? (
          <NodeError error={made.error} />
        ) : (
          <p role="status">
            <StatusLabel tone="run">{t("packages.preparing")}</StatusLabel>
          </p>
        )}
      </div>
    </AppDialog>
  );
}

const EMPTY = { name: "", url: "", suite: "", components: "main", key: "" };

/**
 * Adds a package source with its own signing key (SYS-003, ticket 021.6). The key is given as an address or as
 * text; it is read first, and its fingerprint is shown in the review before anything is trusted.
 */
export function AddSourceDialog({ node, apt, onClose }: { node: Node; apt: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [f, setF] = useState(EMPTY);
  const [review, setReview] = useState<{ plan: Plan; keys: SigningKey["keys"] } | null>(null);
  const mayApprove = useMayApprove(review?.plan);
  const make = useMutation({
    mutationFn: async () => {
      const typed = f.key.trim();
      const key = await packagesApi.sourceKey(node.id, /^https:\/\/\S+$/.test(typed) ? { url: typed } : { key: typed });
      const plan = await packagesApi.addSource(node.id, {
        name: f.name.trim(),
        url: f.url.trim(),
        key: key.key,
        ...(apt
          ? {
              suite: f.suite.trim(),
              components: f.components
                .trim()
                .split(/[\s,]+/)
                .filter(Boolean),
            }
          : {}),
      });
      return { plan, keys: key.keys };
    },
    onSuccess: setReview,
  });
  const drop = () => {
    if (review) void packagesApi.withdraw(review.plan.id).catch(() => undefined);
    setReview(null);
  };
  if (review)
    return (
      <SourcePlanDialog
        node={node}
        initial={review.plan}
        keys={review.keys}
        onBack={drop}
        onClose={() => {
          // A plan that is running or done can no longer be withdrawn, and Core says so. One that waits for an
          // owner stays, or there would be nothing left to approve.
          if (mayApprove) void packagesApi.withdraw(review.plan.id).catch(() => undefined);
          onClose();
        }}
      />
    );
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: e.target.value });
  const complete = f.name.trim() && f.url.trim() && f.key.trim() && (!apt || (f.suite.trim() && f.components.trim()));
  const plain = { spellCheck: false, autoCapitalize: "off", autoCorrect: "off" } as const;
  return (
    <AppDialog
      title={t("packages.source.add")}
      onClose={onClose}
      dirty={JSON.stringify(f) !== JSON.stringify(EMPTY)}
      busy={make.isPending}
      onSubmit={() => complete && make.mutate()}
      actions={
        <>
          <Button variant="secondary" type="button" onClick={onClose} disabled={make.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={!complete} loading={make.isPending}>
            {t("packages.source.check")}
          </Button>
        </>
      }
    >
      <Input
        label={t("packages.source.name")}
        description={t("packages.source.nameHint")}
        value={f.name}
        maxLength={32}
        onChange={set("name")}
        {...plain}
      />
      <Input label={t("packages.source.url")} placeholder="https://" value={f.url} onChange={set("url")} {...plain} />
      {apt && (
        <div className="hx-pkg-times">
          <Input
            label={t("packages.source.suite")}
            placeholder="stable"
            value={f.suite}
            onChange={set("suite")}
            {...plain}
          />
          <Input label={t("packages.source.components")} value={f.components} onChange={set("components")} {...plain} />
        </div>
      )}
      <InputArea
        label={t("packages.source.key")}
        description={t("packages.source.keyHint")}
        value={f.key}
        rows={4}
        className="hx-mono"
        onChange={set("key")}
        {...plain}
      />
      <NodeError error={make.error} />
    </AppDialog>
  );
}
