import { Button } from "@cloudflare/kumo/components/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { AppDialog } from "../components/AppDialog";
import { ConfirmDetails, ConfirmFacts } from "../components/ConfirmFacts";
import { StatusLabel } from "../components/StatusLabel";
import { UntrustedName } from "../components/UntrustedText";
import { APPROVALS_PATH, AWAITING, jobHref } from "../jobs/paths";
import { powerApi, type Node } from "../nodes/api";
import { NodeError } from "../nodes/parts";
import { at } from "../nodes/status";
import { useMayApprove, useStepFocus } from "../nodes/system/hooks";
import { hasFailed } from "../nodes/system/model";
import { packageKeys, packagesApi, type Plan } from "./api";
import { checkText, counts, findCheck, makePlans, nodeName, notedChecks, plain, type Work } from "./model";

/** Names from the host, each drawn as untrusted text; a long list is cut with a count. */
export function Names({ names, max = 6 }: { names: string[]; max?: number }) {
  const { t } = useTranslation();
  const shown = names.length > max + 1 ? names.slice(0, max) : names;
  return (
    <>
      {shown.map((n, i) => (
        <span key={n}>
          {i > 0 && t("nodes.listSeparator")}
          <UntrustedName value={n} />
        </span>
      ))}
      {shown.length < names.length && t("packages.andMore", { total: names.length })}
    </>
  );
}

interface Prepared {
  node: Node;
  plans: Plan[];
  error?: unknown;
}
type Sent = Record<string, { jobId: string } | { error: unknown }>;

/**
 * Installs, updates or removes packages on one or more hosts (SYS-001, SYS-002). It opens by having every host
 * work the change out, so the four answers and the list say what will really happen; the button approves and
 * runs exactly those plans. Closing it withdraws them, unless they wait for an owner's approval. A host that
 * cannot is named, and the others go on.
 */
export function ChangeDialog({
  title,
  confirm,
  work,
  danger = false,
  note,
  initial,
  onClose,
}: {
  title: string;
  confirm: string;
  work: Work[];
  danger?: boolean;
  /** What the user should know that no plan says, e.g. what is left out. */
  note?: ReactNode;
  /** A plan already made, opened from the approvals list: it stays when the dialog closes. */
  initial?: { node: Node; plan: Plan };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  const closed = useRef(false);
  const sentIds = useRef(new Set<string>());
  const made = useRef<Plan[]>([]);
  const withdraw = (plans: Plan[]) => {
    for (const pl of plans) if (!sentIds.current.has(pl.id)) void packagesApi.withdraw(pl.id).catch(() => undefined);
  };
  const prepared = useQuery({
    queryKey: ["package-plans", id],
    queryFn: () =>
      Promise.all(
        work.map(async (w): Promise<Prepared> => {
          try {
            const plans = await makePlans(w);
            if (closed.current) withdraw(plans);
            else made.current.push(...plans);
            return { node: w.node, plans };
          } catch (error) {
            return { node: w.node, plans: [], error };
          }
        }),
      ),
    enabled: !initial,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // React runs effects twice in development, so leaving is only taken for closing when nothing mounts again.
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  const hosts: Prepared[] = initial ? [{ node: initial.node, plans: [initial.plan] }] : (prepared.data ?? []);
  const all = hosts.flatMap((h) => h.plans.map((plan) => ({ node: h.node, plan })));
  const ready = all.filter((x) => !hasFailed(x.plan));
  const [sent, setSent] = useState<Sent>({});
  const [running, setRunning] = useState(false);
  const requestIds = useRef(new Map<string, string>());
  const approved = useRef(new Set<string>());
  const isSent = (pl: Plan) => !!sent[pl.id] && "jobId" in sent[pl.id]!;
  const left = ready.filter((x) => !isSent(x.plan));
  const step = ready.length > 0 && left.length === 0 ? "sent" : "confirm";
  const body = useStepFocus(step);
  const mayApprove = useMayApprove(ready.find((x) => x.plan.approval?.ownerRequired)?.plan);

  const run = async () => {
    setRunning(true);
    for (const { node, plan: pl } of left) {
      try {
        if (!requestIds.current.has(pl.id)) requestIds.current.set(pl.id, crypto.randomUUID());
        if (pl.state === AWAITING && !approved.current.has(pl.id)) {
          await powerApi.approve(pl.id, pl.digest);
          approved.current.add(pl.id);
        }
        // From here the plan may be running: closing must not take it back.
        sentIds.current.add(pl.id);
        const { jobId } = await powerApi.execute(pl.id, pl.digest, requestIds.current.get(pl.id)!);
        setSent((s) => ({ ...s, [pl.id]: { jobId } }));
        void client.invalidateQueries({ queryKey: packageKeys.node(node.id) });
      } catch (error) {
        setSent((s) => ({ ...s, [pl.id]: { error } }));
      }
    }
    setRunning(false);
  };
  const close = () => {
    if (mayApprove) withdraw(made.current);
    onClose();
  };
  const several = hosts.length > 1 || all.length > 1;
  const failures = hosts.filter((h) => h.error);

  const actions =
    step === "sent" || !mayApprove ? (
      <Button variant="primary" onClick={close}>
        {t("nodes.done")}
      </Button>
    ) : (
      <>
        <Button variant="secondary" onClick={close} disabled={running}>
          {t("nodes.cancel")}
        </Button>
        <Button
          variant={danger ? "destructive" : "primary"}
          onClick={() => void run()}
          disabled={running || left.length === 0}
          loading={running}
        >
          {confirm}
        </Button>
      </>
    );

  return (
    <AppDialog
      title={step === "sent" ? t("packages.sentTitle") : title}
      onClose={close}
      busy={running}
      actions={actions}
    >
      <div ref={body} tabIndex={-1} role="group" className="hx-dialog-step" aria-label={title}>
        {step === "sent" ? (
          <SentList items={ready} sent={sent} several={several} />
        ) : !initial && prepared.isPending ? (
          <p role="status">
            <StatusLabel tone="run">{t("packages.preparing")}</StatusLabel>
          </p>
        ) : (
          <>
            {ready.length > 0 && <Facts items={ready} several={several} danger={danger} />}
            {note}
            {all.map(({ node, plan }) => (
              <Checks key={plan.id} node={several ? node : undefined} plan={plan} />
            ))}
            {ready.length > 0 && <Details items={ready} several={several} />}
            {failures.map((h) => (
              <div key={h.node.id} className="hx-pkg-host-error">
                <strong>{t("packages.hostFailed", { host: nodeName(h.node) })}</strong>
                <NodeError error={h.error} />
              </div>
            ))}
            {ready.length === 0 && all.length > 0 && <p>{t("nodes.power.planBlocked")}</p>}
            {!mayApprove && <WaitsForOwner />}
            {left.map(({ node, plan }) => {
              const s = sent[plan.id];
              return s && "error" in s ? (
                <div key={plan.id} className="hx-pkg-host-error">
                  {several && <strong>{t("packages.hostFailed", { host: nodeName(node) })}</strong>}
                  <NodeError error={s.error} />
                </div>
              ) : null;
            })}
          </>
        )}
      </div>
    </AppDialog>
  );
}

/** Said to someone who may ask for the change and not approve it. */
export function WaitsForOwner() {
  const { t } = useTranslation();
  return (
    <p>
      {t("nodes.system.waitsForOwner")}{" "}
      <Link className="hx-text-link" to={APPROVALS_PATH}>
        {t("nodes.power.approvals")}
      </Link>
    </p>
  );
}

type Item = { node: Node; plan: Plan };

function Facts({ items, several, danger }: { items: Item[]; several: boolean; danger: boolean }) {
  const { t } = useTranslation();
  const later = items.some((x) => x.plan.schedule);
  const cuts = items.flatMap(({ node, plan }) => {
    const services = (plan.affected ?? []).map((a) => a.name);
    const reboot = findCheck(plan, "restart-needed")?.evidence ?? [];
    const unknown = !!findCheck(plan, "services-known");
    return services.length || reboot.length || unknown ? [{ node, plan, services, reboot, unknown }] : [];
  });
  return (
    <ConfirmFacts
      changes={items.map(({ node, plan }) => {
        const n = counts(plan);
        const words = (["change", "add", "remove"] as const)
          .filter((k) => n[k] > 0)
          .map((k) => t(`packages.count.${k}`, { count: n[k] }))
          .join(t("nodes.listSeparator"));
        return (
          <div key={plan.id}>
            {several && t("packages.onHost", { host: nodeName(node) })}
            {t("packages.doing", {
              when: plan.schedule ? t("packages.at", { time: at(plan.schedule.notBefore) }) : t("packages.now"),
              what: words,
            })}
            <Names names={(plan.changes ?? []).map((c) => c.path)} />
          </div>
        );
      })}
      interrupts={
        cuts.length === 0
          ? t("packages.interruptNone")
          : cuts.map(({ node, plan, services, reboot, unknown }) => (
              <div key={plan.id}>
                {several && t("packages.onHost", { host: nodeName(node) })}
                {services.length > 0 && (
                  <>
                    {t("packages.servicesCut")} <Names names={services} />{" "}
                  </>
                )}
                {reboot.length > 0 && (
                  <>
                    {t("packages.rebootAfter")} <Names names={reboot} />{" "}
                  </>
                )}
                {unknown && t("packages.servicesUnknown")}
              </div>
            ))
      }
      untouched={t("packages.untouched")}
      undo={t(later ? "packages.undo.later" : danger ? "packages.undo.remove" : "packages.undo.now")}
    />
  );
}

function Checks({ node, plan }: { node?: Node; plan: Plan }) {
  const { t } = useTranslation();
  const list = notedChecks(plan);
  if (list.length === 0) return null;
  return (
    <ul className="hx-job-list hx-unit-checks" aria-label={t("nodes.power.checks")}>
      {list.map((c) => (
        <li key={c.id}>
          <StatusLabel tone={c.status === "warning" ? "warn" : "danger"}>
            {t(`nodes.system.checkStatus.${c.status}`)}
          </StatusLabel>
          <span>
            {node && t("packages.onHost", { host: nodeName(node) })}
            {checkText(c, t)}
            {c.id !== "allowed" && !!c.evidence?.length && (
              <>
                {" "}
                <Names names={c.evidence} />
              </>
            )}
            {c.id === "allowed" && c.detail && <UntrustedName value={c.detail} />}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Every package with both versions: exactly what the button allows. */
function Details({ items, several }: { items: Item[]; several: boolean }) {
  const { t } = useTranslation();
  return (
    <ConfirmDetails hint={t("packages.detailsHint")}>
      {items.map(({ node, plan }) => (
        <div key={plan.id}>
          {several && <h3 className="hx-dialog-h3">{nodeName(node)}</h3>}
          <ul className="hx-pkg-steps">
            {(plan.changes ?? []).map((c) => (
              <li key={`${c.op}:${c.path}`}>
                <UntrustedName value={c.path} />
                <span className="hx-sub hx-mono">
                  <UntrustedName value={plain(c.before) ?? t("packages.notInstalled")} /> →{" "}
                  <UntrustedName value={plain(c.after) ?? t("packages.removed")} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </ConfirmDetails>
  );
}

function SentList({ items, sent, several }: { items: Item[]; sent: Sent; several: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <p>{t(items.some((x) => x.plan.schedule) ? "packages.sentLater" : "packages.sent")}</p>
      <ul className="hx-pkg-sent">
        {items.map(({ node, plan }) => {
          const s = sent[plan.id];
          return s && "jobId" in s ? (
            <li key={plan.id}>
              {several && t("packages.onHost", { host: nodeName(node) })}
              {plan.schedule && `${t("packages.at", { time: at(plan.schedule.notBefore) })} `}
              <Link className="hx-text-link" to={jobHref(s.jobId)}>
                {t("nodes.power.followJob")}
              </Link>
            </li>
          ) : null;
        })}
      </ul>
    </>
  );
}
