import { Button } from "@cloudflare/kumo/components/button";
import { Checkbox } from "@cloudflare/kumo/components/checkbox";
import { Input } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../api/client";
import type { components } from "../api/schema.gen";
import { authKeys } from "../auth/api";
import { AuthError, Notice } from "../auth/parts";
import { useSession } from "../auth/session";
import { browserTimeZone } from "../lib/time";

type S = components["schemas"];
const BASE = "/management/v1";

const accountApi = {
  changePassword: (body: { current: string; new: string; keepTokens: boolean }) =>
    apiFetch<S["PasswordChange"]>(`${BASE}/me/password`, { method: "POST", body }),
  setTimeZone: (timeZone: string) =>
    apiFetch<{ user: S["User"] }>(`${BASE}/me/preferences`, { method: "PATCH", body: { timeZone } }),
};

/** Core's minimum password length (iam.MinPasswordLength). */
const MIN_PASSWORD = 12;

/**
 * Change your own password (ticket 015.1): it takes the current one; every other device is signed out and,
 * unless kept, the account's API tokens stop working, since whoever knew the old password could have made one.
 */
export function PasswordPanel() {
  const { t } = useTranslation();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [keepTokens, setKeepTokens] = useState(false);
  const change = useMutation({
    mutationFn: () => accountApi.changePassword({ current, new: next, keepTokens }),
    onSuccess: () => {
      setCurrent("");
      setNext("");
      setAgain("");
    },
  });
  const mismatch = again !== "" && again !== next;
  const short = next !== "" && next.length < MIN_PASSWORD;
  return (
    <section className="hx-panel" aria-labelledby="hx-password">
      <div className="hx-panel-head">
        <h2 id="hx-password">{t("account.password.title")}</h2>
      </div>
      <form
        className="hx-panel-body hx-account-form"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate();
        }}
      >
        <p className="hx-note">{t("account.password.what")}</p>
        <Input
          label={t("account.password.current")}
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCurrent(e.target.value)}
        />
        <Input
          label={t("account.password.new")}
          description={t("account.password.hint", { count: MIN_PASSWORD })}
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNext(e.target.value)}
        />
        <Input
          label={t("account.password.again")}
          type="password"
          autoComplete="new-password"
          value={again}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAgain(e.target.value)}
        />
        <Checkbox
          label={t("account.password.keepTokens")}
          checked={keepTokens}
          onCheckedChange={(v: boolean) => setKeepTokens(v === true)}
        />
        {mismatch && <Notice tone="danger">{t("account.password.mismatch")}</Notice>}
        <AuthError
          error={change.error}
          messages={{
            INVALID_CREDENTIALS: t("account.password.wrongCurrent"),
            VALIDATION_FAILED: t("account.password.rejected"),
          }}
        />
        {change.isSuccess && (
          <Notice tone="ok">
            {t("account.password.done", { sessions: change.data.sessionsRevoked, tokens: change.data.tokensRevoked })}
          </Notice>
        )}
        <div>
          <Button
            variant="primary"
            type="submit"
            disabled={!current || !next || short || next !== again}
            loading={change.isPending}
          >
            {t("account.password.submit")}
          </Button>
        </div>
      </form>
    </section>
  );
}

/** Zones offered: every IANA zone the browser knows, or a short list when it cannot enumerate them. */
function zoneList(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  try {
    const all = intl.supportedValuesOf?.("timeZone");
    if (all && all.length > 0) return all;
  } catch {
    // fall through to the short list
  }
  return [
    "UTC",
    "Asia/Taipei",
    "Asia/Tokyo",
    "Europe/London",
    "Europe/Berlin",
    "America/New_York",
    "America/Los_Angeles",
  ];
}

/** The zone times are shown in for this account (ticket 015.1); empty follows the browser. */
export function TimeZonePanel() {
  const { t } = useTranslation();
  const session = useSession();
  const client = useQueryClient();
  const saved = session.status === "signed-in" ? (session.session.user.timeZone ?? "") : "";
  const save = useMutation({
    mutationFn: (zone: string) => accountApi.setTimeZone(zone),
    onSuccess: () => client.invalidateQueries({ queryKey: authKeys.session }),
  });
  const items = useMemo(() => {
    const zones = zoneList();
    // A saved zone this browser does not list is still shown as chosen, not silently replaced.
    const all = saved && !zones.includes(saved) ? [saved, ...zones] : zones;
    return [
      { value: "", label: t("account.timeZone.browser", { zone: browserTimeZone() }) },
      ...all.map((z) => ({ value: z, label: z })),
    ];
  }, [saved, t]);
  return (
    <section className="hx-panel" aria-labelledby="hx-timezone">
      <div className="hx-panel-head">
        <h2 id="hx-timezone">{t("account.timeZone.title")}</h2>
      </div>
      <div className="hx-panel-body hx-account-form">
        <p className="hx-note">{t("account.timeZone.what")}</p>
        <Select
          className="hx-idle-select"
          label={t("account.timeZone.label")}
          items={items}
          value={saved}
          disabled={save.isPending || session.status !== "signed-in"}
          onValueChange={(v: unknown) => {
            if (typeof v === "string" && v !== saved) save.mutate(v);
          }}
        />
        <AuthError error={save.error} />
      </div>
    </section>
  );
}
