import { Button } from "@cloudflare/kumo/components/button";
import { Dialog } from "@cloudflare/kumo/components/dialog";
import { XIcon } from "@phosphor-icons/react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DirtyContext } from "./dialogDirty";
import { KeepFocusInside } from "./KeepFocusInside";

type Size = "sm" | "base" | "lg" | "xl";

interface Closing {
  onClose: () => void;
  /** Something was typed or changed that closing would drop. */
  dirty?: boolean;
  /** A request is running: nothing closes the dialog. */
  busy?: boolean;
  /**
   * The dialog shows something that cannot be shown again (a one-time secret): a click on the backdrop does
   * not close it, Esc and its buttons do.
   */
  noBackdropClose?: boolean;
  /** Saves what was typed and closes. Leave out when what was typed cannot be saved as it is. */
  onSaveAndClose?: () => void;
}

/**
 * The frame of every dialog, so that closing works the same everywhere (DESIGN.md 對話框關閉規則):
 *
 * - nothing typed: the backdrop, Esc and the close button close it, which means cancel;
 * - something typed (`dirty`): the backdrop does not close it and the frame flashes; Esc and the close button
 *   ask whether to keep editing, close without saving, or save and close when `onSaveAndClose` is given;
 * - a request is running (`busy`): nothing closes it.
 *
 * `children` is the dialog's content below the title, or a function of whether the question is showing, for
 * content that hides its own buttons meanwhile. Most dialogs use AppDialog, which lays out body and buttons.
 */
export function DialogShell({
  title,
  children,
  onClose,
  dirty = false,
  busy = false,
  noBackdropClose = false,
  onSaveAndClose,
  size = "base",
  className,
}: Closing & {
  title: ReactNode;
  children: ReactNode | ((asking: boolean) => ReactNode);
  size?: Size;
  className?: string;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const mark = useRef<HTMLSpanElement>(null);
  const inner = useRef(false);
  const flash = () => {
    const el = mark.current?.closest<HTMLElement>(".hx-dialog");
    if (!el) return;
    el.classList.remove("hx-dialog--flash");
    // Reading the box restarts the animation when the backdrop is clicked twice.
    void el.offsetWidth;
    el.classList.add("hx-dialog--flash");
  };
  const change = (open: boolean, details?: { reason?: string }) => {
    if (open || busy) return;
    const outside = details?.reason === "outside-press";
    if (!dirty && !inner.current) {
      if (outside && noBackdropClose) flash();
      else onClose();
      return;
    }
    // Only a deliberate close asks. Focus leaving the frame (a button that was just clicked and is gone) and
    // other reasons leave it as it is.
    if (details?.reason === "escape-key" || details?.reason === "close-press") setAsking(true);
    else if (outside) flash();
  };
  const showing = asking && !busy;
  return (
    <Dialog.Root open onOpenChange={change}>
      <Dialog className={className ? `hx-dialog ${className}` : "hx-dialog"} size={size}>
        <Dialog.Title className="hx-dialog-title">{title}</Dialog.Title>
        <span ref={mark} hidden />
        <KeepFocusInside dialog={mark} />
        <DirtyContext.Provider value={inner}>
          {typeof children === "function" ? children(showing) : children}
        </DirtyContext.Provider>
        {showing && (
          <div className="hx-dialog-ask" role="group" aria-label={t("dialog.unsaved")}>
            <span>{t("dialog.unsaved")}</span>
            <div className="hx-dialog-actions">
              {/* Focus moves to the question, so a keyboard or screen-reader user meets it at once. */}
              <Button variant="secondary" autoFocus onClick={() => setAsking(false)}>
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
        )}
        <Dialog.Close className="hx-ib hx-dialog-x" disabled={busy} aria-label={t("dialog.dismiss")}>
          <XIcon size={16} aria-hidden="true" />
        </Dialog.Close>
      </Dialog>
    </Dialog.Root>
  );
}

/**
 * A dialog with a body and a row of buttons. While it asks about unsaved input its own buttons are replaced
 * by the question. With `onSubmit` the body and the buttons are one form, so Enter in a field submits.
 */
export function AppDialog({
  title,
  children,
  actions,
  onSubmit,
  size,
  className,
  ...closing
}: Closing & {
  title: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  onSubmit?: () => void;
  size?: Size;
  className?: string;
}) {
  return (
    <DialogShell title={title} size={size} className={className} {...closing}>
      {(asking) => {
        const content = (
          <>
            <div className={onSubmit ? "hx-dialog-body hx-form" : "hx-dialog-body"}>{children}</div>
            {!asking && <div className="hx-dialog-actions">{actions}</div>}
          </>
        );
        return onSubmit ? (
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (!asking) onSubmit();
            }}
          >
            {content}
          </form>
        ) : (
          content
        );
      }}
    </DialogShell>
  );
}
