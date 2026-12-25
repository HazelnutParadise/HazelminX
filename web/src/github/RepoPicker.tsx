import { Button, LinkButton } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { Input } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { Table } from "@cloudflare/kumo/components/table";
import { ArrowLeftIcon, FileIcon, FolderIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { isApiError } from "../auth/api";
import { Notice } from "../auth/parts";
import { KeepFocusInside } from "../components/KeepFocusInside";
import { StatusLabel } from "../components/StatusLabel";
import { activeLocale } from "../i18n";
import { formatRelative } from "../lib/time";
import { When } from "../projects/parts";
import { useNow } from "../shell/useNow";
import {
  COMPOSE,
  GH_CODE,
  githubApi,
  githubKeys,
  INVENTORY,
  STATE,
  type ComposeProject,
  type Connection,
  type RepoItem,
  type RepoQuery,
  type Resolved,
  type SyncStatus,
} from "./api";
import { GitHubError } from "./parts";
import { CONNECTIONS_PATH } from "./paths";
import { shortSha, SYNC_TONE, syncView } from "./status";
import "../nodes/nodes.css";
import "../projects/projects.css";
import "./github.css";
import { UntrustedName } from "../components/UntrustedText";

/** What the picker hands back: a repository read through one chosen connection, fixed to a commit. */
export type RepoSelection =
  | {
      kind: "github";
      connectionId: string;
      connectionName: string;
      repository: RepoItem;
      /** What the user picked (branch, tag or SHA) and the commit it pointed to then. */
      ref: string;
      refKind: RefKind;
      resolved: Resolved;
      compose: ComposeProject;
    }
  | { kind: "manual"; url: string };

type RefKind = "branch" | "tag" | "commit";

/** How many sync steps one 重新同步 press runs before handing back (each step reads at most 10 GitHub pages). */
const MAX_SYNC_STEPS = 30;

/**
 * 挑選 GitHub 倉庫 (board E-RepoPicker, ticket 048.2), shared by 新增專案 and later by 專案 › 設定 › 來源. Every row
 * names the connection it was read through; the same repository through two connections is two rows and the
 * user picks one, which is then used alone: when it stops working the picker says why and never switches to
 * the other. Closing keeps whatever the caller already had.
 */
export function RepoPicker({ onPick, onClose }: { onPick: (s: RepoSelection) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<RepoItem | null>(null);
  return (
    <Dialog.Root open onOpenChange={(o: boolean) => !o && onClose()}>
      <Dialog className="hx-dialog hx-gh-picker" size="xl">
        <KeepFocusInside />
        <Dialog.Title className="hx-dialog-title">
          {picked ? t("github.picker.versionTitle") : t("github.picker.title")}
        </Dialog.Title>
        {picked ? (
          <VersionStep repo={picked} onBack={() => setPicked(null)} onPick={onPick} onClose={onClose} />
        ) : (
          <RepoStep onPick={setPicked} onManual={(url) => onPick({ kind: "manual", url })} />
        )}
        {!picked && (
          <div className="hx-dialog-actions">
            <Button variant="secondary" onClick={onClose}>
              {t("github.cancel")}
            </Button>
          </div>
        )}
      </Dialog>
    </Dialog.Root>
  );
}

function RepoStep({ onPick, onManual }: { onPick: (r: RepoItem) => void; onManual: (url: string) => void }) {
  const { t } = useTranslation();
  const connections = useQuery({ queryKey: githubKeys.connections, queryFn: githubApi.connections });
  const conns = connections.data?.items ?? [];
  const [connectionId, setConnectionId] = useState("");
  const [text, setText] = useState("");
  const q = useDeferredValue(text.trim());
  const [owner, setOwner] = useState("");
  const [visibility, setVisibility] = useState("");
  const [archived, setArchived] = useState<"false" | "">("false");
  const [manual, setManual] = useState(false);
  const shown = connectionId ? conns.filter((c) => c.id === connectionId) : conns;
  const filter: RepoQuery = { connectionId, q, owner, visibility, archived };
  const repos = useInfiniteQuery({
    queryKey: githubKeys.repositories(filter),
    queryFn: ({ pageParam }) => githubApi.repositories({ ...filter, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.page?.nextCursor || undefined,
    enabled: conns.length > 0,
  });
  const rows = repos.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const owners = [...new Set(rows.map((r) => r.owner.login))].sort();
  const filtered = q !== "" || owner !== "" || visibility !== "" || archived === "";

  if (connections.isError) return <GitHubError error={connections.error} />;
  if (connections.data && conns.length === 0) {
    return (
      <div className="hx-dialog-body">
        <Notice tone="warn">{t("github.picker.noConnections")}</Notice>
        <div className="hx-state-actions">
          <LinkButton variant="primary" href={CONNECTIONS_PATH}>
            {t("github.connect")}
          </LinkButton>
        </div>
      </div>
    );
  }

  return (
    <div className="hx-dialog-body hx-gh-step">
      <div className="hx-gh-filters">
        <Select
          className="hx-gh-account-select"
          label={t("github.picker.connection")}
          items={[
            { value: "", label: t("github.picker.allConnections") },
            ...conns.map((c) => ({ value: c.id, label: `${c.name} (@${c.account.login})` })),
          ]}
          value={connectionId}
          onValueChange={(v: unknown) => setConnectionId(typeof v === "string" ? v : "")}
        />
        <div className="hx-filter-search hx-gh-search">
          <Input
            label={t("github.picker.search")}
            value={text}
            autoComplete="off"
            spellCheck={false}
            placeholder="owner/name"
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
          />
          <MagnifyingGlassIcon size={16} aria-hidden="true" className="hx-filter-search-icon" />
        </div>
        <Select
          className="hx-filter-select"
          label={t("github.picker.owner")}
          items={[{ value: "", label: t("github.picker.any") }, ...owners.map((o) => ({ value: o, label: o }))]}
          value={owner}
          onValueChange={(v: unknown) => setOwner(typeof v === "string" ? v : "")}
        />
        <div className="hx-chips" role="group" aria-label={t("github.picker.visibility")}>
          {(["", "public", "private"] as const).map((v) => (
            <button
              key={v || "all"}
              type="button"
              className="hx-chip"
              aria-pressed={visibility === v}
              onClick={() => setVisibility(v)}
            >
              {t(`github.visibility.${v || "all"}`)}
            </button>
          ))}
          <button
            type="button"
            className="hx-chip"
            aria-pressed={archived === ""}
            onClick={() => setArchived(archived === "" ? "false" : "")}
          >
            {t("github.picker.withArchived")}
          </button>
        </div>
      </div>

      <SyncLines connections={shown} />

      <div className="hx-table-wrap">
        <Table className="hx-table hx-stack-sm">
          <Table.Header>
            <Table.Row>
              <Table.Head>{t("github.picker.col.repo")}</Table.Head>
              <Table.Head>{t("github.picker.col.via")}</Table.Head>
              <Table.Head>{t("github.picker.col.flags")}</Table.Head>
              <Table.Head>
                <span className="hx-visually-hidden">{t("github.col.actions")}</span>
              </Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {repos.isPending && conns.length > 0 && (
              <Table.Row>
                <Table.Cell colSpan={4} className="hx-muted-cell">
                  {t("loading")}
                </Table.Cell>
              </Table.Row>
            )}
            {rows.map((r) => (
              <RepoRow key={`${r.connectionId}#${r.id}`} repo={r} onPick={() => onPick(r)} />
            ))}
          </Table.Body>
        </Table>
      </div>
      {repos.isError && <GitHubError error={repos.error} />}
      {repos.hasNextPage && (
        <Button variant="secondary" loading={repos.isFetchingNextPage} onClick={() => void repos.fetchNextPage()}>
          {t("github.picker.more")}
        </Button>
      )}
      {repos.data && rows.length === 0 && (
        <NotFound filtered={filtered} connections={shown} onManual={() => setManual(true)} />
      )}
      {rows.length > 0 && !manual && (
        <button type="button" className="hx-gh-linkish" onClick={() => setManual(true)}>
          {t("github.picker.manual")}
        </button>
      )}
      {manual && <ManualRepo onSubmit={onManual} />}
    </div>
  );
}

function RepoRow({ repo: r, onPick }: { repo: RepoItem; onPick: () => void }) {
  const { t } = useTranslation();
  const now = useNow(60_000);
  const usable = r.connectionState === STATE.active;
  const pushed = r.pushedAt ? formatRelative(r.pushedAt, now, activeLocale(), t("github.justNow")) : null;
  return (
    <Table.Row>
      <Table.Cell>
        <div className="hx-gh-account">
          <strong className="hx-mono">
            <UntrustedName value={r.fullName} />
          </strong>
          <span className="hx-gh-sub">
            {pushed ? t("github.picker.pushed", { when: pushed }) : t("github.picker.neverPushed")}
          </span>
        </div>
      </Table.Cell>
      <Table.Cell>
        <div className="hx-gh-account">
          <span>{r.connectionName}</span>
          <span className="hx-gh-sub">{t(`github.kind.${r.connectionKind}`, { defaultValue: r.connectionKind })}</span>
        </div>
      </Table.Cell>
      <Table.Cell>
        <div className="hx-gh-flags">
          <span className="hx-gh-tag">{t(`github.visibility.${r.visibility}`, { defaultValue: r.visibility })}</span>
          {r.archived && <span className="hx-gh-tag hx-gh-tag--warn">{t("github.picker.archived")}</span>}
          {r.fork && <span className="hx-gh-tag">{t("github.picker.fork")}</span>}
          {r.stale && <span className="hx-gh-tag hx-gh-tag--warn">{t("github.picker.stale")}</span>}
          {r.connectionState === STATE.needsReauth && (
            <span className="hx-gh-tag hx-gh-tag--danger">{t("github.status.needsReauth")}</span>
          )}
          {r.connectionState === STATE.disabled && <span className="hx-gh-tag">{t("github.status.disabled")}</span>}
        </div>
      </Table.Cell>
      <Table.Cell className="hx-gh-actions">
        {usable ? (
          <Button
            variant="secondary"
            onClick={onPick}
            aria-label={t("github.picker.pickFor", { name: r.fullName, via: r.connectionName })}
          >
            {t("github.picker.pick")}
          </Button>
        ) : (
          <LinkButton variant="secondary" href={CONNECTIONS_PATH}>
            {t("github.picker.fixConnection")}
          </LinkButton>
        )}
      </Table.Cell>
    </Table.Row>
  );
}

/** One line per connection: what is loaded apart from whether the whole inventory was read (GH-T05, GH-T06). */
function SyncLines({ connections }: { connections: Connection[] }) {
  const results = useQueries({
    queries: connections.map((c) => ({ queryKey: githubKeys.sync(c.id), queryFn: () => githubApi.sync(c.id) })),
  });
  return (
    <ul className="hx-gh-sync" aria-live="polite">
      {connections.map((c, i) => (
        <SyncLine key={c.id} connection={c} sync={results[i]?.data?.sync} error={results[i]?.error} />
      ))}
    </ul>
  );
}

function SyncLine({ connection: c, sync, error }: { connection: Connection; sync?: SyncStatus; error: unknown }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const view = syncView(sync);
  const run = useMutation({
    mutationFn: async () => {
      let s = (await githubApi.syncStep(c.id)).sync;
      for (let i = 1; i < MAX_SYNC_STEPS && s.state === INVENTORY.syncing; i++) {
        qc.setQueryData(githubKeys.sync(c.id), { sync: s });
        s = (await githubApi.syncStep(c.id)).sync;
      }
      return s;
    },
    onSuccess: (s) => qc.setQueryData(githubKeys.sync(c.id), { sync: s }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["github", "repositories"] }),
  });
  const failed = (sync?.sources ?? []).filter((s) => s.error);
  const retryAt = sync?.retryAt ?? (sync?.sources ?? []).find((s) => s.retryAt)?.retryAt;
  return (
    <li className="hx-gh-sync-line">
      <strong>
        <UntrustedName value={c.name} />
      </strong>
      <StatusLabel tone={SYNC_TONE[view]}>{t(`github.sync.${view}`)}</StatusLabel>
      {sync && <span className="hx-gh-sub">{t("github.sync.loaded", { count: sync.repositories })}</span>}
      {view === "rateLimited" && retryAt && (
        <span className="hx-gh-sub">
          {t("github.sync.retryAt")} <When iso={retryAt} />
        </span>
      )}
      <Button
        variant="secondary"
        loading={run.isPending}
        disabled={c.state !== STATE.active}
        onClick={() => run.mutate()}
      >
        {t("github.sync.run")}
      </Button>
      {failed.length > 0 && (
        <ul className="hx-gh-sync-errors">
          {failed.map((s) => (
            <li key={s.key}>
              {s.login ? `${s.login}：` : `${t(`github.sync.source.${s.kind}`, { defaultValue: s.kind })}：`}
              <span lang="en">{s.error}</span>
            </li>
          ))}
        </ul>
      )}
      {c.state !== STATE.active && (
        <span className="hx-gh-sub">{t(`github.sync.connection_${c.state}`, { defaultValue: "" })}</span>
      )}
      <GitHubError error={error ?? run.error} />
    </li>
  );
}

/** Nothing found: the ways out keep the draft (GH-T05 page on 找不到 Repo). */
function NotFound({
  filtered,
  connections,
  onManual,
}: {
  filtered: boolean;
  connections: Connection[];
  onManual: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="hx-gh-card">
      <strong>{filtered ? t("github.picker.noMatch") : t("github.picker.noRepos")}</strong>
      <p className="hx-note">{t("github.picker.notFoundHelp")}</p>
      <ul className="hx-gh-help">
        <li>{t("github.picker.help.sync")}</li>
        <li>{t("github.picker.help.check", { count: connections.length })}</li>
      </ul>
      <div className="hx-state-actions">
        <LinkButton variant="secondary" href={CONNECTIONS_PATH}>
          {t("github.picker.checkAuth")}
        </LinkButton>
        <LinkButton variant="secondary" href={CONNECTIONS_PATH}>
          {t("github.picker.addAuth")}
        </LinkButton>
        <Button variant="secondary" onClick={onManual}>
          {t("github.picker.manual")}
        </Button>
      </div>
    </div>
  );
}

const REPO_URL = /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+?)(\.git)?\/?$/;

function ManualRepo({ onSubmit }: { onSubmit: (url: string) => void }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState("");
  const m = REPO_URL.exec(url.trim());
  return (
    <form
      className="hx-gh-manual"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (m) onSubmit(m[1]!);
      }}
    >
      <Input
        label={t("github.picker.manualLabel")}
        value={url}
        autoComplete="off"
        spellCheck={false}
        className="hx-mono"
        placeholder="https://github.com/owner/name"
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setUrl(e.target.value)}
        description={t("github.picker.manualHint")}
        error={url.trim() !== "" && !m ? t("github.picker.manualInvalid") : undefined}
      />
      <Button variant="secondary" type="submit" disabled={!m}>
        {t("github.picker.useManual")}
      </Button>
    </form>
  );
}

function VersionStep({
  repo,
  onBack,
  onPick,
  onClose,
}: {
  repo: RepoItem;
  onBack: () => void;
  onPick: (s: RepoSelection) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const c = repo.connectionId;
  const [kind, setKind] = useState<RefKind>("branch");
  const [branch, setBranch] = useState(repo.defaultBranch);
  const [tag, setTag] = useState("");
  const [sha, setSha] = useState("");
  const [directory, setDirectory] = useState<string | null>(null);
  const branches = useQuery({
    queryKey: githubKeys.refs("branches", c, repo.id),
    queryFn: () => githubApi.branches(c, repo.id),
  });
  const tags = useQuery({
    queryKey: githubKeys.refs("tags", c, repo.id),
    queryFn: () => githubApi.tags(c, repo.id),
    enabled: kind === "tag",
  });
  const ref =
    kind === "branch" ? branch : kind === "tag" ? tag : /^[0-9a-f]{7,40}$/i.test(sha.trim()) ? sha.trim() : "";
  const resolved = useQuery({
    queryKey: githubKeys.resolve(c, repo.id, ref),
    queryFn: () => githubApi.resolve(c, repo.id, ref),
    enabled: ref !== "",
    retry: false,
  });
  const commit = resolved.data?.resolved.commit;
  const compose = useQuery({
    queryKey: githubKeys.compose(c, repo.id, commit?.sha ?? ""),
    queryFn: () => githubApi.compose(c, repo.id, commit!.sha),
    enabled: !!commit?.sha,
    retry: false,
  });
  const scan = compose.data?.compose;
  const projects = scan?.projects ?? [];
  const chosen = scan?.state === COMPOSE.one ? projects[0] : projects.find((p) => p.directory === directory);
  const empty =
    isApiError(branches.error, GH_CODE.empty) ||
    isApiError(resolved.error, GH_CODE.empty) ||
    scan?.state === COMPOSE.empty ||
    (branches.data && (branches.data.items ?? []).length === 0);

  return (
    <>
      <div className="hx-dialog-body hx-gh-step">
        <div className="hx-gh-picked">
          <button type="button" className="hx-ib hx-ib--line" aria-label={t("github.picker.back")} onClick={onBack}>
            <ArrowLeftIcon size={16} aria-hidden="true" />
          </button>
          <div className="hx-gh-account">
            <strong className="hx-mono">
              <UntrustedName value={repo.fullName} />
            </strong>
            <span className="hx-gh-sub">{t("github.picker.via", { name: repo.connectionName })}</span>
          </div>
        </div>

        {empty ? (
          <Notice tone="warn">{t("github.compose.empty")}</Notice>
        ) : (
          <>
            <fieldset className="hx-gh-fieldset">
              <legend>{t("github.version.title")}</legend>
              <div className="hx-chips" role="group" aria-label={t("github.version.kind")}>
                {(["branch", "tag", "commit"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="hx-chip"
                    aria-pressed={kind === k}
                    onClick={() => setKind(k)}
                  >
                    {t(`github.version.${k}`)}
                  </button>
                ))}
              </div>
              {kind === "branch" && (
                <Select
                  label={t("github.version.branch")}
                  items={
                    (branches.data?.items ?? []).length > 0
                      ? (branches.data?.items ?? []).map((b) => ({ value: b.name, label: b.name }))
                      : [{ value: repo.defaultBranch, label: repo.defaultBranch }]
                  }
                  value={branch}
                  onValueChange={(v: unknown) => typeof v === "string" && setBranch(v)}
                />
              )}
              {kind === "tag" &&
                (tags.data && (tags.data.items ?? []).length === 0 ? (
                  <p className="hx-note">{t("github.version.noTags")}</p>
                ) : (
                  <Select
                    label={t("github.version.tag")}
                    items={[
                      { value: "", label: t("github.version.pickTag") },
                      ...(tags.data?.items ?? []).map((x) => ({ value: x.name, label: x.name })),
                    ]}
                    value={tag}
                    onValueChange={(v: unknown) => setTag(typeof v === "string" ? v : "")}
                  />
                ))}
              {kind === "commit" && (
                <Input
                  label={t("github.version.sha")}
                  value={sha}
                  autoComplete="off"
                  spellCheck={false}
                  className="hx-mono"
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSha(e.target.value)}
                  error={sha.trim() !== "" && ref === "" ? t("github.version.shaInvalid") : undefined}
                />
              )}
              <GitHubError error={branches.error ?? tags.error ?? resolved.error} />
              {commit && (
                <div className="hx-gh-pinned">
                  <span>
                    {t("github.version.pinned")}{" "}
                    <code className="hx-mono" title={commit.sha}>
                      {shortSha(commit.sha)}
                    </code>
                  </span>
                  <span className="hx-gh-sub">
                    {commit.message.split("\n")[0]} · {commit.author} · <When iso={commit.date} />
                  </span>
                  {kind !== "commit" && <span className="hx-gh-sub">{t("github.version.movesLater")}</span>}
                </div>
              )}
            </fieldset>

            {commit && (
              <fieldset className="hx-gh-fieldset">
                <legend>{t("github.compose.title")}</legend>
                {compose.isPending && <p className="hx-note">{t("loading")}</p>}
                <GitHubError error={compose.error} />
                {scan?.state === COMPOSE.none && <Notice tone="warn">{t("github.compose.none")}</Notice>}
                {scan?.state === COMPOSE.one && projects[0] && <ComposeFiles project={projects[0]} />}
                {scan?.state === COMPOSE.several && (
                  <>
                    <p className="hx-note">{t("github.compose.several", { count: projects.length })}</p>
                    <div className="hx-chips" role="group" aria-label={t("github.compose.directory")}>
                      {projects.map((p) => (
                        <button
                          key={p.directory}
                          type="button"
                          className="hx-chip hx-mono"
                          aria-pressed={directory === p.directory}
                          onClick={() => setDirectory(p.directory)}
                        >
                          {p.directory || "/"}
                        </button>
                      ))}
                    </div>
                    {chosen && <ComposeFiles project={chosen} />}
                  </>
                )}
                {scan?.truncated && <p className="hx-note">{t("github.compose.truncated")}</p>}
              </fieldset>
            )}
            {commit && <Browser connectionId={c} repoId={repo.id} sha={commit.sha} />}
          </>
        )}
      </div>
      <div className="hx-dialog-actions">
        <Button variant="secondary" onClick={onClose}>
          {t("github.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={!commit || !chosen}
          onClick={() =>
            commit &&
            chosen &&
            resolved.data &&
            onPick({
              kind: "github",
              connectionId: c,
              connectionName: repo.connectionName,
              repository: repo,
              ref,
              refKind: kind,
              resolved: resolved.data.resolved,
              compose: chosen,
            })
          }
        >
          {t("github.picker.use")}
        </Button>
      </div>
    </>
  );
}

/** The files docker compose reads in that directory, in order, and the base files it would leave out. */
export function ComposeFiles({ project }: { project: ComposeProject }) {
  const { t } = useTranslation();
  return (
    <div className="hx-gh-compose">
      <span>
        {t("github.compose.directoryIs")} <code className="hx-mono">{project.directory || "/"}</code>
      </span>
      <ol className="hx-mono">
        {(project.files ?? []).map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ol>
      <span className="hx-gh-sub">{t("github.compose.order")}</span>
      {(project.ignored ?? []).length > 0 && (
        <span className="hx-gh-sub">
          {t("github.compose.ignored")} <span className="hx-mono">{(project.ignored ?? []).join(", ")}</span>
        </span>
      )}
    </div>
  );
}

/** Directory browsing at the pinned commit, directories first. */
function Browser({ connectionId, repoId, sha }: { connectionId: string; repoId: number; sha: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState("");
  const dir = useQuery({
    queryKey: githubKeys.directory(connectionId, repoId, sha, path),
    queryFn: () => githubApi.directory(connectionId, repoId, sha, path),
    enabled: open,
  });
  const up = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  return (
    <details className="hx-gh-browser" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>{t("github.browse.title")}</summary>
      <p className="hx-gh-sub hx-mono">/{path}</p>
      <GitHubError error={dir.error} />
      <ul>
        {path !== "" && (
          <li>
            <button type="button" className="hx-gh-linkish" onClick={() => setPath(up)}>
              ..
            </button>
          </li>
        )}
        {(dir.data?.directory.entries ?? []).map((e) => (
          <li key={e.path}>
            {e.type === "dir" ? (
              <button type="button" className="hx-gh-linkish" onClick={() => setPath(e.path)}>
                <FolderIcon size={14} aria-hidden="true" /> {e.name}/
              </button>
            ) : (
              <span>
                <FileIcon size={14} aria-hidden="true" /> {e.name}
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
