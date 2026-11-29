import { useTranslation } from "react-i18next";
import { StatusPill } from "../components/StatusPill";
import { PLATFORM_MODE, usePlatformState } from "./platform";

/**
 * The bar across the top while the platform itself is degraded (addendum 03 機制四, ROB-004): what is wrong
 * and what can still be done. It cannot be dismissed and leaves by itself when the platform recovers. Hosts
 * that do not answer have their own bar; this one is only about the platform.
 */
export function DegradationBanner() {
  const { t } = useTranslation();
  const state = usePlatformState();
  if (!state?.degraded) return null;
  const readOnly = state.mode === PLATFORM_MODE.databaseReadOnly;
  return (
    <div className="hx-degraded" role="status">
      <StatusPill tone={state.writable ? "warn" : "danger"}>
        {readOnly ? t("platform.readOnly.title") : t("platform.other.title")}
      </StatusPill>
      <span className="hx-note">
        {readOnly ? t("platform.readOnly.detail") : t("platform.other.detail", { mode: state.mode })}
      </span>
    </div>
  );
}
