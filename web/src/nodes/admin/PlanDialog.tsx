import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { AppDialog } from "../../components/AppDialog";
import { ConfirmFacts } from "../../components/ConfirmFacts";
import { StatusLabel } from "../../components/StatusLabel";
import { jobHref } from "../../jobs/paths";
import { Names, WaitsForOwner } from "../../packages/ChangeDialog";
import { NodeError } from "../parts";
import { useMayApprove, useRunPlan, useStepFocus } from "../system/hooks";
import { hasFailed } from "../system/model";
import { RunError } from "../system/plan";
import { adminApi, type Plan } from "./api";

/** Checks whose evidence is a code for programs, not something to read. */
const CODES = ["process-protected", "process-readable", "account-protected", "accounts-readable", "sudo-readable"];

/**
 * What stands in the way of a plan or needs a look. `words` holds a sentence per check id; an id whose meaning
 * depends on the result or on the verb has one for each ("way-in-failed", "services-use-it-delete").
 */
function Checks({ plan, words, verb }: { plan: Plan; words: string; verb: string }) {
  const { t } = useTranslation();
  const list = (plan.checks ?? []).filter((c) => c.status !== "pass");
  if (list.length === 0) return null;
  return (
    <ul className="hx-job-list hx-unit-checks" aria-label={t("nodes.power.checks")}>
      {list.map((c) => (
        <li key={c.id}>
          <StatusLabel tone={c.status === "warning" ? "warn" : "danger"}>
            {t(`nodes.system.checkStatus.${c.status}`)}
          </StatusLabel>
          <span>
            {t([`${words}.${c.id}-${c.status}`, `${words}.${c.id}-${verb}`, `${words}.${c.id}`], {
              defaultValue: c.detail ?? c.id,
            })}
            {!CODES.includes(c.id) && !!c.evidence?.length && (
              <>
                {" "}
                <Names names={c.evidence} max={8} />
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One change to a host that the host is asked about first. What has to be filled in comes first (`form`); then
 * the plan is made, so the four answers and the warnings say what the host said, and the button approves and
 * runs exactly that plan. Going back or closing withdraws it, unless it waits for an owner or came from the
 * approvals list.
 */
export function PlanDialog({
  title,
  confirm,
  verb,
  words,
  danger = false,
  form,
  make,
  facts,
  typeName,
  safer,
  sentNote,
  refresh,
  initialPlan,
  onClose,
}: {
  title: string;
  /** The button that runs the plan: the action's own word. */
  confirm: string;
  verb: string;
  /** Translation prefix of the sentences for checks. */
  words: string;
  danger?: boolean;
  form?: { body: ReactNode; ready: boolean; dirty: boolean };
  make: () => Promise<Plan>;
  facts: (plan: Plan) => ComponentProps<typeof ConfirmFacts>;
  /** What cannot be brought back asks for this name first. */
  typeName?: string;
  /** A way that loses nothing, next to the typed name. */
  safer?: { label: string; onSelect: () => void };
  sentNote?: ReactNode;
  /** The query to read again once the job was sent. */
  refresh: readonly unknown[];
  initialPlan?: Plan;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  /** Which plan is asked for; 0 is none, the form is showing. */
  const [asked, setAsked] = useState(form ? 0 : 1);
  const count = useRef(asked);
  const wanted = useRef(asked);
  const [typed, setTyped] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  /** Plans that may be running: they are not taken back. */
  const ran = useRef(new Set<string>());
  const closed = useRef(false);
  const withdraw = (pl: Plan) => void adminApi.withdraw(pl.id).catch(() => undefined);
  const made = useQuery({
    queryKey: ["host-plan", id, asked],
    queryFn: async () => {
      const pl = await make();
      // Closed or gone back while the host was asked: nobody will see this plan.
      if (closed.current || wanted.current !== asked) withdraw(pl);
      return pl;
    },
    enabled: !initialPlan && asked > 0,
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
  const plan = initialPlan ?? (asked > 0 ? made.data : undefined);
  const run = useRunPlan((job) => {
    setJobId(job);
    void client.invalidateQueries({ queryKey: refresh });
  });
  const mayApprove = useMayApprove(plan);
  const step = jobId ? "sent" : plan || !form ? "confirm" : "form";
  const body = useStepFocus(step);
  const preparing = !plan && asked > 0 && made.isFetching;

  const drop = () => {
    if (plan && !initialPlan && !jobId && mayApprove && !ran.current.has(plan.id)) withdraw(plan);
  };
  const close = () => {
    drop();
    onClose();
  };
  const ask = () => {
    count.current += 1;
    wanted.current = count.current;
    setAsked(count.current);
  };
  const back = () => {
    drop();
    run.reset();
    wanted.current = 0;
    setAsked(0);
    setTyped("");
  };

  const actions =
    step === "sent" || !mayApprove ? (
      <Button variant="primary" type="button" onClick={close}>
        {t("nodes.done")}
      </Button>
    ) : step === "form" ? (
      <>
        <Button variant="secondary" type="button" onClick={close} disabled={preparing}>
          {t("nodes.cancel")}
        </Button>
        <Button variant="primary" type="submit" disabled={!form!.ready || preparing} loading={preparing}>
          {t("nodes.admin.next")}
        </Button>
      </>
    ) : (
      <>
        <Button
          variant="secondary"
          type="button"
          onClick={form && !initialPlan ? back : close}
          disabled={run.isPending}
        >
          {t(form && !initialPlan ? "nodes.admin.back" : "nodes.cancel")}
        </Button>
        <Button
          variant={danger ? "destructive" : "primary"}
          type="button"
          onClick={() => {
            ran.current.add(plan!.id);
            run.mutate(plan!);
          }}
          disabled={!plan || hasFailed(plan) || run.isPending || (typeName !== undefined && typed !== typeName)}
          loading={run.isPending}
        >
          {confirm}
        </Button>
      </>
    );

  return (
    <AppDialog
      title={step === "sent" ? t("nodes.admin.sentTitle", { what: confirm }) : title}
      onClose={close}
      busy={run.isPending}
      dirty={step === "form" ? form!.dirty : step === "confirm" && (typed !== "" || (!!form?.dirty && !initialPlan))}
      actions={actions}
      onSubmit={step === "form" ? () => form!.ready && !preparing && ask() : undefined}
    >
      <div ref={body} tabIndex={-1} role="group" className="hx-dialog-step" aria-label={title}>
        {step === "sent" ? (
          <>
            <p>{t("nodes.admin.sent")}</p>
            {sentNote && <p>{sentNote}</p>}
            <p>
              <Link className="hx-text-link" to={jobHref(jobId!)}>
                {t("nodes.power.followJob")}
              </Link>
            </p>
          </>
        ) : step === "form" ? (
          <>
            {form!.body}
            {asked > 0 && <NodeError error={made.error} />}
          </>
        ) : !plan ? (
          made.isError ? (
            <NodeError error={made.error} />
          ) : (
            <p role="status">
              <StatusLabel tone="run">{t("nodes.system.reading")}</StatusLabel>
            </p>
          )
        ) : (
          <>
            <ConfirmFacts {...facts(plan)} />
            <Checks plan={plan} words={words} verb={verb} />
            {hasFailed(plan) ? (
              <p>{t("nodes.power.planBlocked")}</p>
            ) : !mayApprove ? (
              <WaitsForOwner />
            ) : (
              typeName !== undefined && (
                <Input
                  label={t("nodes.admin.typeName", { name: typeName })}
                  value={typed}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTyped(e.target.value)}
                />
              )
            )}
            {safer && (
              <div>
                <Button
                  variant="secondary"
                  type="button"
                  disabled={run.isPending}
                  onClick={() => {
                    drop();
                    safer.onSelect();
                  }}
                >
                  {safer.label}
                </Button>
              </div>
            )}
            <RunError error={run.error} />
          </>
        )}
      </div>
    </AppDialog>
  );
}
