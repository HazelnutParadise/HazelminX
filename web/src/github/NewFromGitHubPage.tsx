import { Button, LinkButton } from "@cloudflare/kumo/components/button";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Notice } from "../auth/parts";
import { PROJECTS_PATH } from "../projects/paths";
import { PageHead } from "../shell/PageShell";
import { useDocumentTitle } from "../shell/useDocumentTitle";
import { useGitHubPermissions } from "./hooks";
import { ComposeFiles, RepoPicker, type RepoSelection } from "./RepoPicker";
import { shortSha } from "./status";
import "./github.css";

/**
 * 新增專案 › GitHub (ticket 048.2): pick a repository, a version fixed to a commit and the Compose project. The
 * choice stays on the page while the picker is reopened or closed. Turning it into a project and deploying it
 * is ticket 049; until then the page ends at the summary.
 */
export function NewFromGitHubPage() {
  const { t } = useTranslation();
  useDocumentTitle(t("github.import.title"));
  const perms = useGitHubPermissions();
  const [draft, setDraft] = useState<RepoSelection | null>(null);
  const [picking, setPicking] = useState(false);
  return (
    <div className="hx-narrow">
      <PageHead
        title={t("github.import.title")}
        actions={
          <LinkButton variant="secondary" href={PROJECTS_PATH}>
            {t("github.cancel")}
          </LinkButton>
        }
      />
      {perms.use === false && <Notice tone="warn">{t("github.noAccess.detail")}</Notice>}
      <section className="hx-gh-card" aria-labelledby="hx-gh-source">
        <h2 id="hx-gh-source">{t("github.import.source")}</h2>
        {!draft && <p className="hx-note">{t("github.import.none")}</p>}
        {draft?.kind === "manual" && (
          <dl className="hx-gh-facts">
            <dt>{t("github.import.repo")}</dt>
            <dd className="hx-mono">{draft.url}</dd>
            <dt>{t("github.import.via")}</dt>
            <dd>{t("github.import.manual")}</dd>
          </dl>
        )}
        {draft?.kind === "github" && (
          <>
            <dl className="hx-gh-facts">
              <dt>{t("github.import.repo")}</dt>
              <dd className="hx-mono">{draft.repository.fullName}</dd>
              <dt>{t("github.import.via")}</dt>
              <dd>{draft.connectionName}</dd>
              <dt>{t("github.import.version")}</dt>
              <dd>
                {t(`github.version.${draft.refKind}`)} <span className="hx-mono">{draft.ref}</span> →{" "}
                <code className="hx-mono" title={draft.resolved.commit.sha}>
                  {shortSha(draft.resolved.commit.sha)}
                </code>
              </dd>
            </dl>
            <ComposeFiles project={draft.compose} />
          </>
        )}
        <div className="hx-state-actions">
          <Button
            variant={draft ? "secondary" : "primary"}
            disabled={perms.use !== true}
            onClick={() => setPicking(true)}
          >
            {draft ? t("github.import.change") : t("github.import.pick")}
          </Button>
        </div>
      </section>
      {draft && <Notice tone="info">{t("github.import.next")}</Notice>}
      {picking && (
        <RepoPicker
          onClose={() => setPicking(false)}
          onPick={(s) => {
            setDraft(s);
            setPicking(false);
          }}
        />
      )}
    </div>
  );
}
