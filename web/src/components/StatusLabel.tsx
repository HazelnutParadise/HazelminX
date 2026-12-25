import type { ReactNode } from "react";
import "./system.css";

/**
 * ok: working or finished. warn: needs a look. danger: failed or cut off. run: happening right now.
 * off: stopped, ended or not started. info: a fact that is none of these, such as maintenance.
 */
export type StatusTone = "ok" | "warn" | "danger" | "run" | "off" | "info";

/** The mark of a state: every state has its own shape, so it reads without color (DESIGN.md Shapes). */
export function StatusShape({ tone }: { tone: StatusTone }) {
  return <span className={`hx-status-shape hx-status-shape--${tone}`} aria-hidden="true" />;
}

/** A state on screen: its shape and the words, on no ground of its own (direction E boards, `.st`). */
export function StatusLabel({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return (
    <span className={`hx-status hx-status--${tone}`}>
      <StatusShape tone={tone} />
      <span>{children}</span>
    </span>
  );
}
