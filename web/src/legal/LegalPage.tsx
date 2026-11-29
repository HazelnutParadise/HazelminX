import { Table } from "@cloudflare/kumo/components/table";
import { useTranslation } from "react-i18next";
import { PageHead } from "../shell/PageShell";
import { useDocumentTitle } from "../shell/useDocumentTitle";
import data from "./third-party.gen.json";
import "./legal.css";

interface Row {
  name: string;
  version: string;
  licence: string;
}

const GROUPS = ["go", "rust", "npm"] as const;

/**
 * 法律與授權 (ticket 095, UI-010, T-122): what HazelminX is licensed under, the projects it is built from, and
 * the licence of every package it ships. The lists come from scripts/licences/gen.py, which reads the lock
 * files; nothing here is typed by hand. This is the one place where upstream names and links appear.
 */
export function LegalPage() {
  const { t, i18n } = useTranslation();
  useDocumentTitle(t("legal.title"));
  const zh = i18n.language.startsWith("zh");
  return (
    <>
      <PageHead title={t("legal.title")} />
      <section className="hx-panel" aria-labelledby="hx-legal-own">
        <div className="hx-panel-head">
          <h2 id="hx-legal-own">{t("legal.own.title")}</h2>
        </div>
        <div className="hx-panel-body hx-legal-text">
          <p>{t("legal.own.licence", { licence: data.hazelminx.licence })}</p>
          <p className="hx-note">{zh ? data.hazelminx.licenceNoteZh : data.hazelminx.licenceNote}</p>
          <p className="hx-note">{t("legal.own.files")}</p>
        </div>
      </section>

      <section className="hx-panel" aria-labelledby="hx-legal-sources">
        <div className="hx-panel-head">
          <h2 id="hx-legal-sources">{t("legal.sources.title")}</h2>
        </div>
        <div className="hx-table-wrap">
          <Table className="hx-table hx-cards-sm">
            <Table.Header>
              <Table.Row>
                <Table.Head>{t("legal.col.project")}</Table.Head>
                <Table.Head>{t("legal.col.version")}</Table.Head>
                <Table.Head>{t("legal.col.licence")}</Table.Head>
                <Table.Head>{t("legal.col.use")}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {data.sources.map((s) => (
                <Table.Row key={s.name}>
                  <Table.Cell>
                    <div className="hx-name">{s.name}</div>
                    {/* Attribution, not a way to the upstream product: the source repository, opened apart. */}
                    <a className="hx-sub hx-mono hx-legal-link" href={s.url} target="_blank" rel="noreferrer noopener">
                      {s.url.replace(/^https:\/\//, "")}
                    </a>
                  </Table.Cell>
                  <Table.Cell data-label={t("legal.col.version")}>
                    <span className="hx-mono hx-legal-wrap">{s.version}</span>
                  </Table.Cell>
                  <Table.Cell data-label={t("legal.col.licence")}>
                    <span className="hx-mono">{s.licence}</span>
                  </Table.Cell>
                  <Table.Cell data-label={t("legal.col.use")}>
                    <span>{zh ? s.useZh : s.use}</span>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      </section>

      <section className="hx-panel" aria-labelledby="hx-legal-packages">
        <div className="hx-panel-head">
          <h2 id="hx-legal-packages">{t("legal.packages.title")}</h2>
        </div>
        <div className="hx-panel-body hx-legal-text">
          <p className="hx-note">{t("legal.packages.lead")}</p>
          {GROUPS.map((g) => {
            const rows = data.packages[g] as Row[];
            return (
              <details key={g} className="hx-legal-group">
                <summary>{t(`legal.packages.${g}`, { count: rows.length })}</summary>
                <div className="hx-table-wrap">
                  <Table className="hx-table hx-legal-packages">
                    <Table.Header>
                      <Table.Row>
                        <Table.Head>{t("legal.col.package")}</Table.Head>
                        <Table.Head>{t("legal.col.version")}</Table.Head>
                        <Table.Head>{t("legal.col.licence")}</Table.Head>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {rows.map((r) => (
                        <Table.Row key={`${r.name}@${r.version}`}>
                          <Table.Cell className="hx-mono">{r.name}</Table.Cell>
                          <Table.Cell className="hx-mono">{r.version}</Table.Cell>
                          <Table.Cell className="hx-mono">{r.licence}</Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table>
                </div>
              </details>
            );
          })}
        </div>
      </section>
    </>
  );
}
