import { Button, LinkButton } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router";
import type { ApiError } from "../api/client";
import { isApiError } from "../auth/api";
import { AUTH_PATHS } from "../auth/nextPath";
import { AuthCard, Notice } from "../auth/parts";
import { ApiErrorMessage } from "../components/RawMessage";
import { at } from "../nodes/status";
import { useDocumentTitle } from "../shell/useDocumentTitle";
import { membersApi, tokenFromHash } from "./api";
import { grantLines } from "./model";
import "./members.css";

const NO_NAMES = { node: new Map<string, string>(), project: new Map<string, string>() };

/**
 * Accepting an invitation: the link's token is in the address fragment. The page shows who invited the
 * reader and what the account will be able to do, then takes a username and a password. The new account
 * signs in afterwards like any other.
 */
export function InvitePage() {
  const { t } = useTranslation();
  useDocumentTitle(t("invite.title"));
  const { hash } = useLocation();
  const token = useMemo(() => tokenFromHash(hash), [hash]);
  const preview = useQuery({
    queryKey: ["invitation-preview", token],
    queryFn: () => membersApi.preview(token!),
    enabled: !!token,
    retry: false,
    staleTime: Infinity,
  });
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const accept = useMutation({
    mutationFn: () =>
      membersApi.accept({ token: token!, username: username.trim(), password, displayName: displayName.trim() }),
  });

  if (accept.isSuccess) {
    return (
      <AuthCard title={t("invite.done.title")}>
        <p>{t("invite.done.detail", { username: accept.data.user.username })}</p>
        <LinkButton href={AUTH_PATHS.login} variant="primary">
          {t("invite.done.signIn")}
        </LinkButton>
      </AuthCard>
    );
  }
  const dead =
    !token || isApiError(preview.error, "INVITATION_INVALID") || isApiError(accept.error, "INVITATION_INVALID");
  if (dead) {
    return (
      <AuthCard title={t("invite.invalid.title")}>
        <p>{t("invite.invalid.detail")}</p>
      </AuthCard>
    );
  }
  if (preview.isError) {
    return (
      <AuthCard title={t("invite.title")}>
        <ApiErrorMessage error={preview.error as unknown as ApiError} />
      </AuthCard>
    );
  }
  if (!preview.data) return null;

  const p = preview.data;
  const lines = grantLines(p.grants ?? [], NO_NAMES, t);
  const mismatch = again !== "" && again !== password;
  return (
    <AuthCard title={t("invite.title")} subtitle={t("invite.from", { name: p.createdByName, label: p.label })}>
      <section className="hx-invite-offer" aria-label={t("invite.offer")}>
        {lines.length === 0 ? (
          <p className="hx-note">{t("invite.noRoles")}</p>
        ) : (
          <ul>
            {lines.map((l) => (
              <li key={l.key}>
                {l.role} · {l.scope}
              </li>
            ))}
          </ul>
        )}
        <p className="hx-note">{t("invite.expires", { time: at(p.expiresAt) ?? p.expiresAt })}</p>
      </section>
      <form
        className="hx-members-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!mismatch) accept.mutate();
        }}
      >
        <Input
          label={t("auth.username")}
          description={t("invite.usernameHint")}
          value={username}
          autoComplete="username"
          spellCheck={false}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUsername(e.target.value)}
        />
        <Input
          label={t("invite.displayName")}
          value={displayName}
          maxLength={100}
          autoComplete="name"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDisplayName(e.target.value)}
        />
        <Input
          label={t("auth.password")}
          description={t("invite.passwordHint")}
          type="password"
          value={password}
          autoComplete="new-password"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPassword(e.target.value)}
        />
        <Input
          label={t("invite.passwordAgain")}
          type="password"
          value={again}
          autoComplete="new-password"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAgain(e.target.value)}
        />
        {mismatch && <Notice tone="danger">{t("invite.mismatch")}</Notice>}
        {accept.isError && <ApiErrorMessage error={accept.error as unknown as ApiError} />}
        <Button
          variant="primary"
          type="submit"
          disabled={!username.trim() || !password || password !== again}
          loading={accept.isPending}
        >
          {t("invite.submit")}
        </Button>
      </form>
    </AuthCard>
  );
}
