import { useTranslation } from "react-i18next";
import { Notice } from "../../auth/parts";
import { StatusPill } from "../../components/StatusPill";
import { UntrustedName } from "../../components/UntrustedText";
import { at } from "../status";
import type { HostUnit, ReadFailure } from "./api";
import { unitState } from "./model";

export function UnitStatus({ unit }: { unit: HostUnit }) {
  const { t } = useTranslation();
  const s = unitState(unit);
  const text = t(`nodes.system.state.${s.key}`, { defaultValue: unit.activeState });
  return s.tone ? <StatusPill tone={s.tone}>{text}</StatusPill> : <span className="hx-muted">{text}</span>;
}

/** The host answered nothing this time: why, when, and what the host's side said. */
export function ReadFailed({ failure: f }: { failure: ReadFailure }) {
  const { t } = useTranslation();
  return (
    <Notice tone="danger">
      {t(`nodes.system.readFailed.${f.code}`, { defaultValue: t("nodes.system.readFailed.other") })}
      <div className="hx-sub">
        {at(f.at)} · <UntrustedName className="hx-mono" value={`${f.code}: ${f.message}`} />
      </div>
    </Notice>
  );
}
