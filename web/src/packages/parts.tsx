import { useTranslation } from "react-i18next";
import { StatusLabel } from "../components/StatusLabel";
import { at } from "../nodes/status";

export function UpdateKind({ security }: { security: boolean }) {
  const { t } = useTranslation();
  return (
    <span className={security ? "hx-pkg-kind hx-pkg-kind--security" : "hx-pkg-kind"}>
      {t(security ? "packages.kind.security" : "packages.kind.normal")}
    </span>
  );
}

/** When the host last fetched its package lists: old lists miss updates. */
export function ListsAge({ at: when }: { at: string | null | undefined }) {
  const { t } = useTranslation();
  return (
    <span className="hx-note">{when ? t("packages.listsAt", { time: at(when) }) : t("packages.listsUnknown")}</span>
  );
}

export function Reboot({ needed }: { needed: boolean }) {
  const { t } = useTranslation();
  return needed ? (
    <span className="hx-pkg-reboot">
      <StatusLabel tone="warn">{t("packages.reboot.yes")}</StatusLabel>
    </span>
  ) : (
    <>{t("packages.reboot.no")}</>
  );
}
