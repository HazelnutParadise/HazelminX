import { useLayoutEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

function tabbable(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) =>
      el.tabIndex >= 0 && !el.matches(":disabled") && (el.checkVisibility?.({ visibilityProperty: true }) ?? true),
  );
}

/**
 * Moves the focus at once where the dialog library does it a frame later.
 *
 * The library focuses a dialog's first control in the next animation frame, and when Tab reaches one of the
 * hidden guards at the dialog's edges it queues the jump back for the next frame as well, without looking at
 * whether the focus has moved on meanwhile. On a busy machine that late jump took the focus out of a field
 * while somebody typed: the rest of the text and Enter went to the close button, and the dialog closed.
 *
 * Goes anywhere inside a `Dialog`; every `Dialog.Root` in this project needs one (`KeepFocusInside.test.ts`).
 */
export function KeepFocusInside() {
  const mark = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const dialog = mark.current?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]');
    if (!dialog) return;
    // A field with autoFocus has it already.
    const enter = () => {
      if (dialog.isConnected && !dialog.contains(document.activeElement)) tabbable(dialog)[0]?.focus();
    };
    enter();
    // A menu that closes in the same update (no animation) gives the focus back to its button right after this.
    queueMicrotask(enter);
    const onFocusIn = (e: FocusEvent) => {
      const guard = e.target as Element;
      if (!guard.hasAttribute?.("data-base-ui-focus-guard")) return;
      const before = !!guard.nextElementSibling?.contains(dialog);
      if (!before && !guard.previousElementSibling?.contains(dialog)) return;
      // The library's own handler must not queue its jump.
      e.stopPropagation();
      const all = tabbable(dialog);
      const backwards = before && dialog.contains(e.relatedTarget as Node | null);
      (backwards ? all.at(-1) : all[0])?.focus();
    };
    window.addEventListener("focusin", onFocusIn, true);
    return () => window.removeEventListener("focusin", onFocusIn, true);
  }, []);
  return <span ref={mark} hidden />;
}
