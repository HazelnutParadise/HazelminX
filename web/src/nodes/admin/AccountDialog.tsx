import { Checkbox } from "@cloudflare/kumo/components/checkbox";
import { Input } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import type { ConfirmFacts } from "../../components/ConfirmFacts";
import { UntrustedName } from "../../components/UntrustedText";
import { Names } from "../../packages/ChangeDialog";
import type { Node } from "../api";
import {
  adminApi,
  adminKeys,
  type Account,
  type AccountGroup,
  type AccountReport,
  type AccountVerb,
  type Plan,
} from "./api";
import { groupChanges, mainGroup, passwordProblem, validFullName, validNewName } from "./model";
import { PlanDialog } from "./PlanDialog";

type InputChange = React.ChangeEvent<HTMLInputElement>;

/** What the list asks for: one action on an account, or a new account. */
export interface AccountAsk {
  verb: AccountVerb;
  /** Left out for a new account. */
  account?: Account;
  /** With sudo: give it, or take back what HazelminX gave. */
  allow?: boolean;
  report: AccountReport;
}

const WORDS = "nodes.accounts.check";

/** The four answers for a plan about an account, from what the plan says. */
function useFacts(verb: AccountVerb, name: string, allow: boolean) {
  const { t } = useTranslation();
  return (pl: Plan): ComponentProps<typeof ConfirmFacts> => {
    const p = (pl.params ?? {}) as { home?: string; shell?: string };
    const act = verb === "sudo" ? (allow ? "sudoAllow" : "sudoTake") : verb;
    const { added, taken } = groupChanges(pl);
    const services = (pl.affected ?? []).map((a) => a.name);
    const inHome = verb === "delete" && !!p.home;
    return {
      changes: (
        <>
          {t(`nodes.accounts.effect.${act}`, { name })}
          {inHome && (
            <div>
              {t("nodes.accounts.effect.home")} <UntrustedName value={p.home!} />
            </div>
          )}
          {verb === "create" && p.shell && <div>{t("nodes.accounts.effect.shell", { shell: p.shell })}</div>}
          {added.length > 0 && (
            <div>
              {t("nodes.accounts.effect.added")} <Names names={added} />
            </div>
          )}
          {taken.length > 0 && (
            <div>
              {t("nodes.accounts.effect.taken")} <Names names={taken} />
            </div>
          )}
        </>
      ),
      interrupts:
        verb === "delete" && services.length > 0 ? (
          <>
            {t("nodes.accounts.interrupt.services")} <Names names={services} />
          </>
        ) : (
          t(`nodes.accounts.interrupt.${act}`)
        ),
      untouched: t(`nodes.accounts.untouched.${inHome ? "deleteHome" : act}`),
      undo: t(`nodes.accounts.undo.${act}`),
    };
  };
}

function useTitle(verb: AccountVerb, name: string, allow: boolean) {
  const { t } = useTranslation();
  const act = verb === "sudo" ? (allow ? "sudoAllow" : "sudoTake") : verb;
  return { title: t(`nodes.accounts.confirm.${act}`, { name }), confirm: t(`nodes.accounts.verb.${act}`) };
}

/** A plan from the approvals list. */
export function AccountPlanReview({ node, plan, onClose }: { node: Node; plan: Plan; onClose: () => void }) {
  const p = plan.params as unknown as { verb: AccountVerb; name: string; allow?: boolean };
  const words = useTitle(p.verb, p.name, p.allow === true);
  const facts = useFacts(p.verb, p.name, p.allow === true);
  return (
    <PlanDialog
      {...words}
      verb={p.verb}
      words={WORDS}
      danger={p.verb === "delete"}
      make={() => Promise.resolve(plan)}
      facts={facts}
      typeName={p.verb === "delete" ? p.name : undefined}
      refresh={adminKeys.accounts(node.id)}
      initialPlan={plan}
      onClose={onClose}
    />
  );
}

export function AccountDialog({
  node,
  ask: { verb, account: a, allow = false, report },
  onInstead,
  onClose,
}: {
  node: Node;
  ask: AccountAsk;
  /** Does something else to the same account. */
  onInstead: (verb: AccountVerb) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const shells = report.shells ?? [];
  const [name, setName] = useState("");
  const [fullName, setFullName] = useState("");
  const [shell, setShell] = useState(() => (shells.includes("/bin/bash") ? "/bin/bash" : (shells[0] ?? "")));
  const had = a?.groups ?? [];
  const [groups, setGroups] = useState<string[]>(had);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [withHome, setWithHome] = useState(false);
  const who = a?.name ?? name;
  const words = useTitle(verb, who, allow);
  const facts = useFacts(verb, who, allow);
  const add = groups.filter((g) => !had.includes(g));
  const remove = had.filter((g) => !groups.includes(g));

  const make = async () => {
    if (verb === "create")
      return adminApi.planAccount(node.id, { verb, name, shell, groups, ...(fullName ? { fullName } : {}) });
    const id = { name: a!.name, uid: a!.uid };
    switch (verb) {
      case "groups":
        return adminApi.planAccount(node.id, { verb, ...id, add, remove });
      case "password": {
        const { draft } = await adminApi.passwordDraft(node.id, id.name, id.uid, password);
        return adminApi.planAccount(node.id, { verb, ...id, draft });
      }
      case "delete":
        return adminApi.planAccount(node.id, { verb, ...id, ...(withHome ? { home: a!.home } : {}) });
      case "sudo":
        return adminApi.planAccount(node.id, { verb, ...id, allow });
      default:
        return adminApi.planAccount(node.id, { verb, ...id });
    }
  };

  const problem = password ? passwordProblem(password) : null;
  const picker = (
    <GroupPicker
      groups={report.groups ?? []}
      picked={groups}
      main={a && mainGroup(a, report.groups ?? [])}
      onChange={setGroups}
    />
  );
  const form =
    verb === "create"
      ? {
          ready: validNewName(name) && validFullName(fullName) && shell !== "",
          dirty: name !== "" || fullName !== "" || groups.length > 0,
          body: (
            <>
              <Input
                label={t("nodes.accounts.form.name")}
                description={t("nodes.accounts.form.nameHint")}
                error={name && !validNewName(name) ? t("nodes.accounts.form.nameBad") : undefined}
                value={name}
                maxLength={32}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                onChange={(e: InputChange) => setName(e.target.value)}
              />
              <Input
                label={t("nodes.accounts.form.fullName")}
                error={validFullName(fullName) ? undefined : t("nodes.accounts.form.fullNameBad")}
                value={fullName}
                autoComplete="off"
                onChange={(e: InputChange) => setFullName(e.target.value)}
              />
              <Select
                label={t("nodes.accounts.form.shell")}
                items={shells.map((s) => ({ value: s, label: s }))}
                value={shell}
                onValueChange={(v: unknown) => typeof v === "string" && v && setShell(v)}
              />
              {picker}
            </>
          ),
        }
      : verb === "groups"
        ? { ready: add.length + remove.length > 0, dirty: add.length + remove.length > 0, body: picker }
        : verb === "password"
          ? {
              ready: password !== "" && !problem && again === password,
              dirty: password !== "" || again !== "",
              body: (
                <>
                  <Input
                    label={t("nodes.accounts.password.new")}
                    description={t("nodes.accounts.password.hint")}
                    error={problem ? t(`nodes.accounts.password.${problem}`) : undefined}
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e: InputChange) => setPassword(e.target.value)}
                  />
                  <Input
                    label={t("nodes.accounts.password.again")}
                    error={again && again !== password ? t("nodes.accounts.password.mismatch") : undefined}
                    type="password"
                    autoComplete="new-password"
                    value={again}
                    onChange={(e: InputChange) => setAgain(e.target.value)}
                  />
                </>
              ),
            }
          : verb === "delete"
            ? {
                ready: true,
                dirty: withHome,
                body: (
                  <>
                    <Checkbox
                      label={t("nodes.accounts.form.withHome")}
                      checked={withHome}
                      onCheckedChange={(v: boolean) => setWithHome(v)}
                    />
                    <p className="hx-sub">
                      <UntrustedName className="hx-mono" value={a!.home} />
                    </p>
                  </>
                ),
              }
            : undefined;

  return (
    <PlanDialog
      {...words}
      verb={verb}
      words={WORDS}
      danger={verb === "delete"}
      form={form}
      make={make}
      facts={facts}
      typeName={verb === "delete" ? who : undefined}
      safer={
        verb === "delete" && !a!.expired
          ? { label: t("nodes.accounts.disableInstead"), onSelect: () => onInstead("disable") }
          : undefined
      }
      sentNote={verb === "create" ? t("nodes.accounts.noLoginYet") : undefined}
      refresh={adminKeys.accounts(node.id)}
      onClose={onClose}
    />
  );
}

/** Groups to be in. The main group stays: an account always has one. */
function GroupPicker({
  groups,
  picked,
  main,
  onChange,
}: {
  groups: AccountGroup[];
  picked: string[];
  main?: string;
  onChange: (groups: string[]) => void;
}) {
  const { t } = useTranslation();
  const sorted = [...groups].sort((a, b) => Number(b.givesRoot) - Number(a.givesRoot) || a.name.localeCompare(b.name));
  return (
    <fieldset className="hx-group-picker">
      <legend>{t("nodes.accounts.form.groups")}</legend>
      <div className="hx-group-list">
        {sorted.map((g) => (
          <Checkbox
            key={g.name}
            label={
              g.name === main
                ? t("nodes.accounts.form.mainGroup", { name: g.name })
                : g.givesRoot
                  ? t("nodes.accounts.form.rootGroup", { name: g.name })
                  : g.name
            }
            checked={picked.includes(g.name)}
            disabled={g.name === main}
            onCheckedChange={(on: boolean) => onChange(on ? [...picked, g.name] : picked.filter((x) => x !== g.name))}
          />
        ))}
      </div>
    </fieldset>
  );
}
