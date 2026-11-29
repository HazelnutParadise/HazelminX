import { useTranslation } from "react-i18next";
import { NavLink, Navigate, useParams } from "react-router";
import { PAGES } from "../app/navigation";
import { ConnectionsSection } from "../github/ConnectionsSection";
import { MembersSection } from "../members/MembersSection";
import { TokensSection } from "../members/TokensSection";
import { PageHead } from "../shell/PageShell";
import { StateBlock } from "../shell/PageStates";
import { useDocumentTitle } from "../shell/useDocumentTitle";
import "../account/account.css";
import "../github/github.css";

/** The 設定 menu (design/redesign/ia.md 設定). 成員 and 連線 are built; the others say so until their tickets land. */
const SETTINGS_SECTIONS = ["members", "connections", "platform", "developer", "migrate"] as const;
type Section = (typeof SETTINGS_SECTIONS)[number];

export function SettingsPage() {
  const { t } = useTranslation();
  const { "*": rest = "" } = useParams();
  const section = SETTINGS_SECTIONS.find((s) => s === rest.split("/")[0]);
  useDocumentTitle(section ? t(`settings.section.${section}`) : t("nav.settings"));
  if (!section) return <Navigate to={`${PAGES.settings.path}/${SETTINGS_SECTIONS[0]}`} replace />;
  return (
    <>
      <PageHead title={t(`settings.section.${section}`)} />
      <p className="hx-note hx-settings-lead">{t(`settings.lead.${section}`)}</p>
      <div className="hx-settings">
        <nav className="hx-settings-menu hx-scroll" aria-label={t("settings.menu")}>
          {SETTINGS_SECTIONS.map((s) => (
            <NavLink key={s} to={`${PAGES.settings.path}/${s}`}>
              {t(`settings.section.${s}`)}
            </NavLink>
          ))}
        </nav>
        <div className="hx-settings-body">
          <SectionBody section={section} />
        </div>
      </div>
    </>
  );
}

function SectionBody({ section }: { section: Section }) {
  const { t } = useTranslation();
  if (section === "connections") return <ConnectionsSection />;
  if (section === "members") return <MembersSection />;
  if (section === "developer") return <TokensSection />;
  const name = t(`settings.section.${section}`);
  return (
    <StateBlock
      title={t("page.emptyTitle", { name })}
      detail={<span className="hx-note">{t("page.emptyHint")}</span>}
    />
  );
}
