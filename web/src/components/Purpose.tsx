import { Select } from "@cloudflare/kumo/components/select";
import { useTranslation } from "react-i18next";
import { PURPOSE, PURPOSE_LEVELS, purposeOf } from "../lib/purpose";
import "./system.css";

/**
 * The purpose-level badge (ROB-005). Nothing is drawn for an unlabelled resource: an empty badge would read
 * as a level. The level is the text; production also carries a mark, so it does not depend on colour.
 */
export function PurposeBadge({ level }: { level: string | null | undefined }) {
  const { t } = useTranslation();
  const l = purposeOf(level);
  if (!l) return null;
  return (
    <span className={`hx-purpose hx-purpose--${l}`} title={t("purpose.badgeTitle", { level: t(`purpose.level.${l}`) })}>
      {l === PURPOSE.production && <span aria-hidden="true">■ </span>}
      {t(`purpose.level.${l}`)}
    </span>
  );
}

/** Chooses a purpose level, or none. */
export function PurposeSelect({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (level: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Select
      label={t("purpose.label")}
      description={t("purpose.hint")}
      items={[
        { value: "", label: t("purpose.none") },
        ...PURPOSE_LEVELS.map((l) => ({ value: l, label: t(`purpose.level.${l}`) })),
      ]}
      value={value}
      disabled={disabled}
      onValueChange={(v: unknown) => onChange(typeof v === "string" ? v : "")}
    />
  );
}
