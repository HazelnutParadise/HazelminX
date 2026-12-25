import { Button } from "@cloudflare/kumo/components/button";
import { Input } from "@cloudflare/kumo/components/input";
import { Select } from "@cloudflare/kumo/components/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppDialog } from "../components/AppDialog";
import { displayTimeZone, zoneList } from "../lib/time";
import { nodeKeys, type Node } from "../nodes/api";
import { NodeError } from "../nodes/parts";
import { packagesApi, type Window } from "./api";
import { nodeName } from "./model";

const DAYS = [1, 2, 3, 4, 5, 6, 0];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

/** When changes that were put off may begin on a host (ticket 021.5). One window for each host. */
export function WindowDialog({ nodes, onClose }: { nodes: Node[]; onClose: () => void }) {
  const [id, setId] = useState(nodes[0]?.id ?? "");
  const node = nodes.find((n) => n.id === id) ?? nodes[0];
  // Another host is another form: what was typed for one is never saved for the other.
  return node ? <WindowForm key={node.id} node={node} nodes={nodes} onPick={setId} onClose={onClose} /> : null;
}

function WindowForm({
  node,
  nodes,
  onPick,
  onClose,
}: {
  node: Node;
  nodes: Node[];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  // The host as it was when the form opened: the list is read again behind the dialog, and saving over a
  // window someone else set meanwhile has to be refused.
  const [opened] = useState(node);
  const was = opened.maintenanceWindow as Window | null | undefined;
  const [w, setW] = useState<Window>(
    was ?? { days: EVERY_DAY, start: "03:00", end: "05:00", timeZone: displayTimeZone() },
  );
  const save = useMutation({
    mutationFn: (next: Window | null) => packagesApi.setWindow(opened.id, opened.version, next),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: nodeKeys.all });
      onClose();
    },
  });
  const zones = useMemo(() => {
    const all = zoneList();
    return (all.includes(w.timeZone) ? all : [w.timeZone, ...all]).map((z) => ({ value: z, label: z }));
  }, [w.timeZone]);
  const dirty =
    JSON.stringify(w) !== JSON.stringify(was ?? null) && JSON.stringify(w) !== JSON.stringify(initialOf(was));
  const toggle = (d: number) =>
    setW((x) => ({
      ...x,
      days: x.days.includes(d) ? x.days.filter((y) => y !== d) : [...x.days, d].sort((a, b) => a - b),
    }));
  const complete = w.days.length > 0 && !!w.start && !!w.end;
  return (
    <AppDialog
      title={t("packages.window.title")}
      onClose={onClose}
      busy={save.isPending}
      dirty={dirty}
      onSubmit={() => complete && save.mutate(w)}
      actions={
        <>
          {was && (
            <Button variant="secondary" type="button" onClick={() => save.mutate(null)} disabled={save.isPending}>
              {t("packages.window.clear")}
            </Button>
          )}
          <Button variant="secondary" type="button" onClick={onClose} disabled={save.isPending}>
            {t("nodes.cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={!complete} loading={save.isPending}>
            {t("packages.window.save")}
          </Button>
        </>
      }
    >
      <p className="hx-note">{t("packages.window.what")}</p>
      {nodes.length > 1 && (
        <Select
          label={t("packages.window.host")}
          items={nodes.map((n) => ({ value: n.id, label: nodeName(n) }))}
          value={node.id}
          disabled={dirty || save.isPending}
          onValueChange={(v: unknown) => typeof v === "string" && onPick(v)}
        />
      )}
      <div className="hx-chips hx-pkg-chips" role="group" aria-label={t("packages.window.days")}>
        {DAYS.map((d) => (
          <button key={d} type="button" className="hx-chip" aria-pressed={w.days.includes(d)} onClick={() => toggle(d)}>
            {t(`packages.window.day.${d}`)}
          </button>
        ))}
      </div>
      <div className="hx-pkg-times">
        <Input
          type="time"
          required
          label={t("packages.window.start")}
          value={w.start}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setW({ ...w, start: e.target.value.slice(0, 5) })}
        />
        <Input
          type="time"
          required
          label={t("packages.window.end")}
          value={w.end}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setW({ ...w, end: e.target.value.slice(0, 5) })}
        />
      </div>
      <Select
        label={t("packages.window.zone")}
        items={zones}
        value={w.timeZone}
        onValueChange={(v: unknown) => typeof v === "string" && v && setW({ ...w, timeZone: v })}
      />
      <NodeError error={save.error} />
    </AppDialog>
  );
}

/** What a host without a window starts from: untouched, it is nothing to lose. */
function initialOf(was: Window | null | undefined): Window | null {
  return was ? null : { days: EVERY_DAY, start: "03:00", end: "05:00", timeZone: displayTimeZone() };
}
