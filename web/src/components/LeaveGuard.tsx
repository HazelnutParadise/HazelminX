import { Button } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { useEffect, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useBlocker } from "react-router";
import { KeepFocusInside } from "./KeepFocusInside";

/**
 * Asks before unsaved changes are left behind (DESIGN.md 未儲存變更): a move to another page or another
 * environment opens a question, and closing or reloading the tab gets the browser's own.
 *
 * `settled` is set by the form right before it moves on by itself, after a save or a deliberate discard. It
 * is a ref because that move happens before the form has rendered again: with only `dirty`, the save's own
 * navigation was held back as an unsaved change and then lost when the form was replaced.
 */
export function LeaveGuard({ dirty, settled }: { dirty: boolean; settled?: RefObject<boolean> }) {
  const { t } = useTranslation();
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && !settled?.current && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (blocker.state !== "blocked") return null;
  return (
    <Dialog.Root open disablePointerDismissal onOpenChange={(o: boolean) => !o && blocker.reset()}>
      <Dialog className="hx-dialog" size="base">
        <KeepFocusInside />
        <Dialog.Title className="hx-dialog-title">{t("leave.title")}</Dialog.Title>
        <div className="hx-dialog-body">
          <p>{t("leave.detail")}</p>
        </div>
        <div className="hx-dialog-actions">
          <Button variant="secondary" onClick={() => blocker.proceed()}>
            {t("leave.discard")}
          </Button>
          <Button variant="primary" onClick={() => blocker.reset()}>
            {t("leave.stay")}
          </Button>
        </div>
      </Dialog>
    </Dialog.Root>
  );
}
