import { CommandPalette } from "@cloudflare/kumo/components/command-palette";
import { HardDrivesIcon, MagnifyingGlassIcon, StackIcon, TreeStructureIcon } from "@phosphor-icons/react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { PAGES, type PageKey } from "../app/navigation";
import { StatusLabel } from "../components/StatusLabel";
import { UntrustedName } from "../components/UntrustedText";
import { displayTimeZone, formatDateTime } from "../lib/time";
import { nodeHref } from "../nodes/paths";
import { hostStatus } from "../nodes/status";
import { envHref, projectHref } from "../projects/paths";
import { FailureDetail } from "./PageStates";
import {
  SEARCH_KIND,
  SEARCH_MAX_QUERY,
  SEARCH_REFRESH_MS,
  searchApi,
  searchKeys,
  type SearchResult,
} from "./searchApi";
import { OPEN_SEARCH_EVENT } from "./searchEvents";

type Item =
  | { type: "page"; id: string; key: PageKey; title: string; path: string }
  | { type: "resource"; id: string; title: string; path: string; result: SearchResult };

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const KIND_ICON = {
  [SEARCH_KIND.node]: HardDrivesIcon,
  [SEARCH_KIND.project]: StackIcon,
  [SEARCH_KIND.environment]: TreeStructureIcon,
} as const;

/** Where a result opens; null for a kind this version of the panel does not know. */
function pathOf(r: SearchResult): string | null {
  switch (r.kind) {
    case SEARCH_KIND.node:
      return nodeHref(r.id);
    case SEARCH_KIND.project:
      return projectHref(r.id);
    case SEARCH_KIND.environment:
      return r.projectId ? envHref(r.projectId, r.id) : null;
    default:
      return null;
  }
}

/** The query sent to Core: what was typed, once typing has paused for `ms`. */
function useDebounced(value: string, ms: number): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

/**
 * ⌘K / Ctrl+K search: page names, and the hosts, projects and environments the account may read (UI-004).
 * Core filters by permission before it compares any text, so the panel only ever holds what the account may
 * see. While the panel is open the results are read again every few seconds: a status next to a result is
 * what holds now, or it says it is the last one seen and when.
 */
export function CommandSearch() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_SEARCH_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_SEARCH_EVENT, onOpen);
    };
  }, []);

  const asked = useDebounced(query.trim().slice(0, SEARCH_MAX_QUERY), 200);
  const found = useQuery({
    queryKey: searchKeys.query(asked),
    queryFn: ({ signal }) => searchApi.query(asked, signal),
    enabled: open && asked.length > 0,
    refetchInterval: SEARCH_REFRESH_MS,
    // While the next query is on its way the previous answer stays, instead of the list blinking empty.
    placeholderData: keepPreviousData,
  });

  const items = useMemo<Item[]>(() => {
    const q = query.trim().toLowerCase();
    const pages: Item[] = Object.values(PAGES)
      .map((p) => ({ type: "page" as const, id: `page:${p.key}`, key: p.key, title: t(`nav.${p.key}`), path: p.path }))
      .filter((p) => !q || p.title.toLowerCase().includes(q) || p.path.includes(q));
    // Results belong to the query they were asked with; nothing is shown for an emptied box.
    const resources: Item[] = (q && asked ? (found.data?.results ?? []) : []).flatMap((r) => {
      const path = pathOf(r);
      return path ? [{ type: "resource" as const, id: `${r.kind}:${r.id}`, title: r.title, path, result: r }] : [];
    });
    return [...resources, ...pages];
  }, [query, asked, found.data, t]);

  const go = (item: Item) => {
    setOpen(false);
    setQuery("");
    void navigate(item.path);
  };

  const shortcut = IS_MAC ? "⌘K" : "Ctrl K";
  const typed = query.trim().length > 0;

  return (
    <>
      <button
        type="button"
        className="hx-search"
        onClick={() => setOpen(true)}
        aria-keyshortcuts={IS_MAC ? "Meta+K" : "Control+K"}
      >
        <MagnifyingGlassIcon size={16} aria-hidden="true" />
        <span className="hx-search-text">{t("shell.search")}</span>
        <kbd className="hx-kbd" aria-hidden="true">
          {shortcut}
        </kbd>
      </button>
      <CommandPalette.Root
        open={open}
        onOpenChange={setOpen}
        items={items}
        value={query}
        onValueChange={setQuery}
        itemToStringValue={(item: Item) => item.title}
        onSelect={(item: Item) => go(item)}
        getSelectableItems={(list: Item[]) => list}
      >
        <CommandPalette.Input
          className="hx-cmd-input"
          placeholder={t("shell.search")}
          aria-label={t("shell.search")}
          maxLength={SEARCH_MAX_QUERY}
        />
        <CommandPalette.List>
          <CommandPalette.Results>
            {(item: Item) => (
              <CommandPalette.Item key={item.id} value={item} onClick={() => go(item)}>
                {item.type === "page" ? <PageRow item={item} /> : <ResourceRow result={item.result} />}
              </CommandPalette.Item>
            )}
          </CommandPalette.Results>
          <CommandPalette.Empty>
            {typed && found.isFetching ? t("shell.searching") : t("shell.searchEmpty")}
          </CommandPalette.Empty>
        </CommandPalette.List>
        {typed && found.isError && (
          <div className="hx-cmd-error" role="alert">
            <FailureDetail
              error={found.error}
              impact={t("shell.searchFailedImpact")}
              onRetry={() => void found.refetch()}
              retrying={found.isFetching}
            />
          </div>
        )}
        {typed && found.data?.truncated && <p className="hx-note hx-cmd-more">{t("shell.searchTruncated")}</p>}
      </CommandPalette.Root>
    </>
  );
}

function PageRow({ item }: { item: Extract<Item, { type: "page" }> }) {
  const { t } = useTranslation();
  const Icon = PAGES[item.key].icon;
  return (
    <span className="hx-cmd-item">
      <Icon size={16} aria-hidden="true" />
      <span className="hx-cmd-title">{item.title}</span>
      <span className="hx-cmd-kind">{t("shell.searchKind.page")}</span>
    </span>
  );
}

function ResourceRow({ result: r }: { result: SearchResult }) {
  const { t, i18n } = useTranslation();
  const Icon = KIND_ICON[r.kind as keyof typeof KIND_ICON] ?? MagnifyingGlassIcon;
  // The same rule as the host list: one host cannot read differently here.
  const status = r.host
    ? hostStatus({
        state: r.host.state,
        maintenance: { enabled: r.host.maintenance },
        revocation: { pending: r.host.revocationPending },
        connection: { state: r.host.connection },
      })
    : null;
  const seen = r.status?.observedAt ? formatDateTime(r.status.observedAt, i18n.language, displayTimeZone()) : null;
  return (
    <span className="hx-cmd-item">
      <Icon size={16} aria-hidden="true" />
      <span className="hx-cmd-text">
        <UntrustedName className="hx-cmd-title" value={r.title} />
        <span className="hx-cmd-detail">
          {t(`shell.searchKind.${r.kind}`, { defaultValue: r.kind })}
          {r.detail ? " · " : ""}
          {r.detail ? <UntrustedName value={r.detail} /> : null}
        </span>
      </span>
      {status && (
        <span className="hx-cmd-status">
          <StatusLabel tone={status.tone}>{t(`nodes.status.${status.key}`)}</StatusLabel>
          {/* A host that is not answering: the pill is the last state seen, and this says when. */}
          {r.status && !r.status.current && (
            <span className="hx-cmd-seen">
              {seen ? t("shell.searchLastSeen", { time: seen }) : t("shell.searchNeverSeen")}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
