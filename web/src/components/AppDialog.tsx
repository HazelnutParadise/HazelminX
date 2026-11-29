import { Button } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

/**
 * The frame every dialog with a title, a body and buttons uses, so that closing works the same everywhere
 * (DESIGN.md 對話框關閉規則):
 *
 * - nothing typed (`dirty` false): the backdrop, Esc and the close button close it, which means cancel;
 * - something typed (`dirty`): the backdrop does not close it and the frame flashes; Esc and the close button
 *   ask whether to keep editing, close without saving, or save and close when `onSaveAndClose` is given;
 * - a request is running (`busy`): nothing closes it.
 *
 * With `onSubmit` the body and the buttons are one form, so Enter in a field submits.
 */
export function AppDialog({
  title,
  children,
  actions,
  onClose,
  dirty = false,
  busy = false,
  onSaveAndClose,
  onSubmit,
  size = "base",
  className,
}: {
  title: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  onClose: () => void;
  dirty?: boolean;
  busy?: boolean;
  /** Saves what was typed and closes. Leave out when what was typed cannot be saved as it is. */
  onSaveAndClose?: () => void;
  onSubmit?: () => void;
  size?: "sm" | "base" | "lg" | "xl";
  className?: string;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const flash = () => {
    const el = frame.current?.closest<HTMLElement>(".hx-dialog");
    if (!el) return;
    el.classList.remove("hx-dialog--flash");
    // Reading the box restarts the animation when the backdrop is clicked twice.
    void el.offsetWidth;
    el.classList.add("hx-dialog--flash");
  };
  const change = (open: boolean, details?: { reason?: string }) => {
    if (open || busy) return;
    if (!dirty) return onClose();
    // Only a deliberate close asks. Focus leaving the frame (a button that was just clicked and is gone) and
    // other reasons leave it as it is.
    if (details?.reason === "escape-key" || details?.reason === "close-press") setAsking(true);
    else if (details?.reason === "outside-press") flash();
  };
  const body = (
    <>
      <div className="hx-dialog-body" ref={frame}>
        {children}
      </div>
      {asking ? (
        <div className="hx-dialog-ask" role="group" aria-label={t("dialog.unsaved")}>
          <span>{t("dialog.unsaved")}</span>
          <div className="hx-dialog-actions">
            <Button variant="secondary" onClick={() => setAsking(false)}>
              {t("dialog.keepEditing")}
            </Button>
            <Button variant="secondary" onClick={onClose}>
              {t("dialog.discard")}
            </Button>
            {onSaveAndClose && (
              <Button
                variant="primary"
                onClick={() => {
                  setAsking(false);
                  onSaveAndClose();
                }}
              >
                {t("dialog.saveAndClose")}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="hx-dialog-actions">{actions}</div>
      )}
    </>
  );
  return (
    <Dialog.Root open onOpenChange={change}>
      <Dialog className={className ? `hx-dialog ${className}` : "hx-dialog"} size={size}>
        <Dialog.Title className="hx-dialog-title">{title}</Dialog.Title>
        {onSubmit ? (
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (!asking) onSubmit();
            }}
          >
            {body}
          </form>
        ) : (
          body
        )}
      </Dialog>
    </Dialog.Root>
  );
}
