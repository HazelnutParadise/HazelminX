import { CaretRightIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import "./system.css";

/**
 * The four answers every confirmation gives before something happens to a host (DESIGN.md 確認框的內容):
 * what changes, whether anything is cut off, what is left alone, and how to go back. All four are required;
 * when one is not known, the caller says that it is not known instead of leaving it out.
 */
export function ConfirmFacts({
  changes,
  interrupts,
  untouched,
  undo,
}: {
  changes: ReactNode;
  interrupts: ReactNode;
  untouched: ReactNode;
  undo: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <dl className="hx-facts">
      <dt>{t("confirm.changes")}</dt>
      <dd>{changes}</dd>
      <dt>{t("confirm.interrupts")}</dt>
      <dd>{interrupts}</dd>
      <dt>{t("confirm.untouched")}</dt>
      <dd>{untouched}</dd>
      <dt>{t("confirm.undo")}</dt>
      <dd>{undo}</dd>
    </dl>
  );
}

/** 「看細節」: commands and before/after differences, closed until asked for. `hint` says what is inside. */
export function ConfirmDetails({ hint, children }: { hint: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <details className="hx-facts-more">
      <summary>
        <CaretRightIcon size={14} aria-hidden="true" />
        {t("confirm.details")}
        <small>{hint}</small>
      </summary>
      <div className="hx-facts-more-body">{children}</div>
    </details>
  );
}
