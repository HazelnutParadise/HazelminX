import { DropdownMenu } from "@cloudflare/kumo/components/dropdown";
import {
  BellIcon,
  CircleNotchIcon,
  GlobeIcon,
  LockKeyIcon,
  MoonIcon,
  ScalesIcon,
  SignOutIcon,
  SunIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { PAGES } from "../app/navigation";
import { useSignOut } from "../auth/session";
import { useShellStatus } from "../app/shellStatus";
import { LANGUAGES, setLanguage, type LanguageCode } from "../i18n";
import { setMode, useMode } from "../prefs/mode";
import { CommandSearch } from "./CommandSearch";
import { MobileNav } from "./MobileNav";
import { LEGAL_PATH } from "../legal/paths";

function JobsLink() {
  const { t } = useTranslation();
  const { jobs } = useShellStatus();
  const shown = jobs !== undefined && jobs > 0;
  // The name holds the words on the button, so asking for them by voice reaches it (WCAG 2.5.3).
  const text = shown ? t("shell.jobsRunning", { n: jobs > 99 ? "99+" : jobs }) : "";
  const label = shown ? `${t("shell.jobs")} · ${text}` : t("shell.jobs");
  return (
    <Link className={shown ? "hx-ib hx-ib--jobs" : "hx-ib"} to={PAGES.activity.path} aria-label={label} title={label}>
      <CircleNotchIcon size={18} aria-hidden="true" />
      {shown && <span>{text}</span>}
    </Link>
  );
}

function AttentionLink() {
  const { t } = useTranslation();
  const { attention } = useShellStatus();
  const shown = attention !== undefined && attention > 0;
  const label = shown
    ? `${t("shell.attention")} · ${t("shell.attentionCount", { count: attention })}`
    : t("shell.attention");
  return (
    <Link className="hx-ib" to={PAGES.monitoring.path} aria-label={label} title={label}>
      <BellIcon size={18} aria-hidden="true" />
      {shown && (
        <b className="hx-attention" aria-hidden="true">
          {attention > 99 ? "99+" : attention}
        </b>
      )}
    </Link>
  );
}

function ThemeButton() {
  const { t } = useTranslation();
  const mode = useMode();
  const label = mode === "dark" ? t("shell.toLight") : t("shell.toDark");
  return (
    <button
      type="button"
      className="hx-ib"
      onClick={() => setMode(mode === "dark" ? "light" : "dark")}
      aria-label={label}
      title={label}
    >
      {mode === "dark" ? <SunIcon size={18} aria-hidden="true" /> : <MoonIcon size={18} aria-hidden="true" />}
    </button>
  );
}

function LanguageItems() {
  const { i18n } = useTranslation();
  return (
    <DropdownMenu.RadioGroup value={i18n.language} onValueChange={(v: string) => void setLanguage(v as LanguageCode)}>
      {LANGUAGES.map((l) => (
        <DropdownMenu.RadioItem key={l.code} value={l.code} lang={l.htmlLang}>
          {l.label}
          <DropdownMenu.RadioItemIndicator />
        </DropdownMenu.RadioItem>
      ))}
    </DropdownMenu.RadioGroup>
  );
}

/** Signed-out top bar: theme and language get its own menu because there is no account menu. */
function LanguageMenu() {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <button type="button" className="hx-ib" aria-label={t("shell.language")} title={t("shell.language")}>
            <GlobeIcon size={18} aria-hidden="true" />
          </button>
        }
      />
      <DropdownMenu.Content align="end" className="hx-menu">
        <LanguageItems />
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

/** Up to two letters for the avatar: first letters of two words, else the start of the name. */
function initials(name: string): string {
  const words = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean);
  const [a, b] = words;
  const two =
    a && b
      ? Array.from(a)[0]! + Array.from(b)[0]!
      : Array.from(a ?? "?")
          .slice(0, 2)
          .join("");
  return two.toUpperCase();
}

function UserMenu() {
  const { t, i18n } = useTranslation();
  const mode = useMode();
  const navigate = useNavigate();
  const { user } = useShellStatus();
  // Starts with the letters on the button, for the same reason as the jobs link.
  const label = user ? `${initials(user.name)} · ${user.name} · ${user.role}` : t("shell.account");
  const languageLabel = LANGUAGES.find((l) => l.code === i18n.language)?.label ?? "";
  const signOut = useSignOut();
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <button type="button" className="hx-ib hx-user" aria-label={label}>
            {user ? (
              <span className="hx-avatar">{initials(user.name)}</span>
            ) : (
              <UserCircleIcon size={18} aria-hidden="true" />
            )}
          </button>
        }
      />
      <DropdownMenu.Content align="end" className="hx-menu">
        {user && (
          <div className="hx-menu-head">
            <strong>{user.name}</strong>
            <span>{[user.role, user.email].filter(Boolean).join(" · ")}</span>
          </div>
        )}
        <DropdownMenu.Item icon={LockKeyIcon} onClick={() => void navigate(PAGES.accountSecurity.path)}>
          {t("shell.accountSecurity")}
        </DropdownMenu.Item>
        <DropdownMenu.Item
          icon={mode === "dark" ? SunIcon : MoonIcon}
          onClick={() => setMode(mode === "dark" ? "light" : "dark")}
        >
          {mode === "dark" ? t("shell.toLight") : t("shell.toDark")}
        </DropdownMenu.Item>
        <DropdownMenu.Sub>
          <DropdownMenu.SubTrigger icon={GlobeIcon}>
            {t("shell.languageCurrent", { language: languageLabel })}
          </DropdownMenu.SubTrigger>
          <DropdownMenu.SubContent className="hx-menu">
            <LanguageItems />
          </DropdownMenu.SubContent>
        </DropdownMenu.Sub>
        <DropdownMenu.Item icon={ScalesIcon} onClick={() => void navigate(LEGAL_PATH)}>
          {t("shell.legal")}
        </DropdownMenu.Item>
        {user && (
          <>
            <DropdownMenu.Separator />
            <DropdownMenu.Item icon={SignOutIcon} onClick={() => void signOut()}>
              {t("shell.signOut")}
            </DropdownMenu.Item>
          </>
        )}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

function Brand({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation();
  return (
    <Link className={collapsed ? "hx-brand hx-brand--mini" : "hx-brand"} to="/" aria-label={t("app.home")}>
      <span className="hx-logo" aria-hidden="true" />
      <span className="hx-brand-name">{t("app.name")}</span>
    </Link>
  );
}

/**
 * Top bar (DESIGN.md Layout): brand, ⌘K search, running jobs (opens 活動), the needs-attention bell (opens 監控)
 * and the account menu, which also holds theme and language. Up to 900px wide the navigation button takes the
 * brand's place and search is an icon, so everything stays on one row at 360px.
 */
export function TopBar({ collapsed = false, mobile = false }: { collapsed?: boolean; mobile?: boolean }) {
  const { signedOut } = useShellStatus();

  if (signedOut) {
    return (
      <header className="hx-top">
        <Brand collapsed={false} />
        <div className="hx-tright">
          <ThemeButton />
          <LanguageMenu />
        </div>
      </header>
    );
  }

  return (
    <header className="hx-top">
      {mobile ? <MobileNav /> : <Brand collapsed={collapsed} />}
      <CommandSearch />
      <div className="hx-tright">
        <JobsLink />
        <AttentionLink />
        <UserMenu />
      </div>
    </header>
  );
}
