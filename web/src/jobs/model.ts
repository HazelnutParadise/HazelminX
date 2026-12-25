import type { TFunction } from "i18next";
import type { StatusTone } from "../components/StatusLabel";
import { groupOf, type Job, type Step } from "./api";

/** What the job does, in the user's words; a kind without a name is shown as it is. */
export function kindLabel(kind: string, t: TFunction): string {
  return t(`jobs.kind.${kind}`, { defaultValue: kind });
}

export function stateTone(state: string): StatusTone {
  // Waiting is not running: only a job that is doing something gets the turning mark.
  if (state === "awaiting_approval") return "warn";
  if (state === "created" || state === "queued") return "off";
  switch (groupOf(state)) {
    case "active":
      return "run";
    case "done":
      return "ok";
    case "cancelled":
      return "off";
    default:
      return "danger";
  }
}

export function stateLabel(state: string, t: TFunction): string {
  return t(`jobs.state.${state}`, { defaultValue: state });
}

/** "第 3 步，共 5 步" while a job with steps is under way; undefined otherwise. */
export function stepProgress(job: Job, t: TFunction): string | undefined {
  const total = job.steps?.length ?? 0;
  if (groupOf(job.state) !== "active" || total === 0) return undefined;
  return t("jobs.stepOf", { n: Math.min(job.currentStep + 1, total), total });
}

/**
 * What the job works on: its resources by name, else nothing. The host is shown in its own place, because a
 * fingerprint means nothing to a person.
 */
export function targetOf(job: Job): string {
  const names = (job.resources ?? []).map((r) => r.id || r.path || r.mount || r.device || "").filter(Boolean);
  return [...new Set(names)].join(", ");
}

/** The branch or tag and the short commit a job deployed, when it came from Git: "main · 3f9a2c1". */
export function sourceOf(job: Job): string {
  const ref = (job.labels?.ref ?? "").replace(/^refs\/(heads|tags)\//, "");
  const commit = (job.labels?.commit ?? "").slice(0, 7);
  return [ref, commit].filter(Boolean).join(" · ");
}

/** Who started the job: a person, a schedule, or the platform itself. */
export function requesterLabel(requester: string | undefined, names: Map<string, string>, t: TFunction): string {
  if (!requester) return t("jobs.requester.unknown");
  if (requester.startsWith("system:")) return t("jobs.requester.system");
  if (requester.startsWith("schedule:")) return t("jobs.requester.schedule");
  return names.get(requester) ?? t("jobs.requester.account");
}

/** Whole seconds a step took, or has taken so far; undefined before it starts. */
export function stepSeconds(step: Step, now: Date): number | undefined {
  if (!step.startedAt) return undefined;
  const from = Date.parse(step.startedAt);
  const to = step.finishedAt ? Date.parse(step.finishedAt) : now.getTime();
  if (Number.isNaN(from) || Number.isNaN(to)) return undefined;
  return Math.max(0, Math.round((to - from) / 1000));
}

/** "8 秒", "1 分 02 秒", "2 小時 05 分". */
export function formatDuration(seconds: number, t: TFunction): string {
  if (seconds < 60) return t("jobs.duration.s", { s: seconds });
  const pad = (n: number) => String(n).padStart(2, "0");
  if (seconds < 3600) return t("jobs.duration.ms", { m: Math.floor(seconds / 60), s: pad(seconds % 60) });
  return t("jobs.duration.hm", { h: Math.floor(seconds / 3600), m: pad(Math.floor((seconds % 3600) / 60)) });
}

export function stepTone(status: string): StatusTone {
  switch (status) {
    case "done":
      return "ok";
    case "running":
      return "run";
    case "pending":
    case "skipped":
      return "off";
    default:
      return "danger";
  }
}
