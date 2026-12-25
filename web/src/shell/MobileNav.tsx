import { ListIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NavLink, useLocation } from "react-router";
import { NAV_FOOT, NAV_MAIN, PAGES, pageForPath, type PageKey } from "../app/navigation";
import { NavCount } from "./NavCount";

/**
 * Navigation up to 900px wide: a button in the top bar opens the sidebar's entries as a panel under it
 * (DESIGN.md Layout). Choosing a page, Esc, a press outside, or the focus leaving closes it.
 */
export function MobileNav() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const current = pageForPath(pathname);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const here = panel.current?.querySelector<HTMLElement>('[aria-current="page"]');
    (here ?? panel.current?.querySelector<HTMLElement>("a"))?.focus();
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const entry = (key: PageKey, { child = false, first = false } = {}) => (
    <NavLink
      key={key}
      to={PAGES[key].path}
      end={PAGES[key].path === "/"}
      className={`hx-mnav-item${child ? " hx-mnav-item--child" : ""}${first ? " hx-mnav-item--first" : ""}`}
      aria-current={key === current ? "page" : undefined}
      onClick={() => setOpen(false)}
    >
      {!child && <EntryIcon page={key} />}
      <span className="hx-nav-label">{t(`nav.${key}`)}</span>
      {PAGES[key].counter && <NavCount kind={PAGES[key].counter} />}
    </NavLink>
  );

  return (
    <div
      ref={root}
      className="hx-mnav"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        setOpen(false);
        button.current?.focus();
      }}
      onBlur={(e) => {
        if (open && e.relatedTarget && !root.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="hx-ib"
        aria-label={t("shell.mainNav")}
        aria-expanded={open}
        aria-controls="hx-mnav-panel"
        onClick={() => setOpen((o) => !o)}
      >
        <ListIcon size={18} aria-hidden="true" />
      </button>
      {open && (
        <nav ref={panel} id="hx-mnav-panel" className="hx-mnav-panel hx-scroll" aria-label={t("shell.mainNav")}>
          {NAV_MAIN.flatMap((e) => [
            entry(e.page, { first: e.first }),
            ...(e.children ?? []).map((c) => entry(c, { child: true })),
          ])}
          {NAV_FOOT.map((k, i) => entry(k, { first: i === 0 }))}
        </nav>
      )}
    </div>
  );
}

function EntryIcon({ page }: { page: PageKey }) {
  const Icon = PAGES[page].icon;
  return <Icon size={16} aria-hidden="true" />;
}
