import { useTranslation } from "react-i18next";
import { StatusLabel } from "../components/StatusLabel";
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
  // Modes with a sentence of their own; any other mode is named as it is.
  const key =
    state.mode === PLATFORM_MODE.databaseReadOnly
      ? "readOnly"
      : state.mode === PLATFORM_MODE.controlSuperseded
        ? "superseded"
        : "other";
  return (
    <div className="hx-degraded" role="status">
      <StatusLabel tone={state.writable ? "warn" : "danger"}>{t(`platform.${key}.title`)}</StatusLabel>
      <span className="hx-note">{t(`platform.${key}.detail`, { mode: state.mode })}</span>
    </div>
  );
}
