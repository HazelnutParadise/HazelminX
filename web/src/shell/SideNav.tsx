import { Sidebar, useSidebar } from "@cloudflare/kumo/components/sidebar";
import { SidebarSimpleIcon } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router";
import { NAV_FOOT, NAV_MAIN, PAGES, pageForPath, type PageKey } from "../app/navigation";
import { NavCount } from "./NavCount";

function Item({
  page,
  current,
  child = false,
  first = false,
}: {
  page: PageKey;
  current?: PageKey;
  child?: boolean;
  first?: boolean;
}) {
  const { t } = useTranslation();
  const def = PAGES[page];
  const label = t(`nav.${page}`);
  return (
    <Sidebar.MenuItem className={child ? "hx-nav-child" : first ? "hx-nav-first" : undefined}>
      <Sidebar.MenuButton
        href={def.path}
        icon={child ? undefined : def.icon}
        active={page === current}
        aria-current={page === current ? "page" : undefined}
        tooltip={label}
      >
        <span className="hx-nav-label">{label}</span>
        {def.counter && <NavCount kind={def.counter} />}
      </Sidebar.MenuButton>
    </Sidebar.MenuItem>
  );
}

function CollapseButton() {
  const { t } = useTranslation();
  const { open, toggleSidebar } = useSidebar();
  const label = open ? t("shell.collapseNav") : t("shell.expandNav");
  return (
    <Sidebar.MenuButton icon={SidebarSimpleIcon} onClick={toggleSidebar} aria-label={label} tooltip={label}>
      {t("shell.collapse")}
    </Sidebar.MenuButton>
  );
}

/** Sidebar (DESIGN.md Layout): the nine entries in their groups with 主機's three indented children, then the footer. */
export function SideNav() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { open } = useSidebar();
  const current = pageForPath(pathname);
  return (
    <Sidebar className="hx-side" role="navigation" aria-label={t("shell.mainNav")}>
      <Sidebar.Content className="hx-scroll">
        <Sidebar.Group>
          <Sidebar.Menu>
            {NAV_MAIN.flatMap((e) => [
              <Item key={e.page} page={e.page} current={current} first={e.first} />,
              ...(open ? (e.children ?? []) : []).map((c) => <Item key={c} page={c} current={current} child />),
            ])}
          </Sidebar.Menu>
        </Sidebar.Group>
      </Sidebar.Content>
      <Sidebar.Footer>
        <Sidebar.Menu>
          {NAV_FOOT.map((p) => (
            <Item key={p} page={p} current={current} />
          ))}
          <Sidebar.MenuItem>
            <CollapseButton />
          </Sidebar.MenuItem>
        </Sidebar.Menu>
      </Sidebar.Footer>
    </Sidebar>
  );
}
