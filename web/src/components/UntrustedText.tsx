import { useMemo } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { clip, hexRows, LOG_LIMIT, NAME_LIMIT, parseAnsi, visibleParts, type TextPart } from "../lib/untrusted";
import "./system.css";

type Mark = NonNullable<TextPart["mark"]>;

function markLabel(t: TFunction, m: Mark): string {
  if (m.kind === "more") return t("untrusted.more", { count: m.count ?? 0 });
  const one = t("untrusted.spoken", { code: m.code, kind: t(`untrusted.kind.${m.kind}`) });
  return m.count && m.count > 1 ? t("untrusted.repeated", { mark: one, count: m.count }) : one;
}

function Parts({ parts }: { parts: TextPart[] }) {
  const { t } = useTranslation();
  return (
    <>
      {parts.map((p, i) =>
        p.mark ? (
          // One labelled symbol: a reader hears what the character is, a sighted user sees its mark.
          <span key={i} className="hx-ctl" role="img" aria-label={markLabel(t, p.mark)} title={markLabel(t, p.mark)}>
            {p.text}
          </span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/**
 * A name from a host or from another person: hidden, reordering and control characters are drawn as visible
 * marks, and a long name wraps instead of being cut (ROB-007, T-175). The text is isolated so nothing in it
 * changes the direction of what stands next to it.
 */
export function UntrustedName({ value, className }: { value: string; className?: string }) {
  const { t } = useTranslation();
  const clipped = useMemo(() => clip(value, NAME_LIMIT, "start"), [value]);
  const parts = useMemo(() => visibleParts(clipped.text), [clipped.text]);
  return (
    <bdi className={className ? `hx-untrusted ${className}` : "hx-untrusted"}>
      <Parts parts={parts} />
      {clipped.cut > 0 && <span className="hx-ctl">{t("untrusted.cutName", { count: clipped.cut })}</span>}
    </bdi>
  );
}

/**
 * A name that may not be valid UTF-8 (api.RawName, T-163): the readable text, and when the host's bytes were
 * not text, a fold-out with the bytes themselves.
 */
export function RawNameText({ name }: { name: { text: string; bytes?: string | null } }) {
  const { t } = useTranslation();
  const rows = useMemo(() => (name.bytes ? hexRows(name.bytes) : []), [name.bytes]);
  return (
    <span className="hx-rawname">
      <UntrustedName value={name.text} />
      {name.bytes && (
        <details className="hx-rawname-bytes">
          <summary>{t("untrusted.bytes")}</summary>
          <pre className="hx-log" tabIndex={0} aria-label={t("untrusted.bytes")}>
            {rows.length > 0
              ? rows.map((r) => `${r.offset}  ${r.hex.padEnd(47)}  ${r.ascii}`).join("\n")
              : t("untrusted.bytesUnreadable")}
          </pre>
        </details>
      )}
    </span>
  );
}

/**
 * Output of a program on a host: colour and style escape sequences become colours, every other escape
 * sequence is removed and the number removed is stated, and remaining control characters are marked.
 */
export function AnsiLog({ lines, label, className }: { lines: string[]; label?: string; className?: string }) {
  const { t } = useTranslation();
  const clipped = useMemo(() => clip(lines.join("\n"), LOG_LIMIT, "end"), [lines]);
  const parsed = useMemo(() => parseAnsi(clipped.text), [clipped.text]);
  return (
    <>
      {clipped.cut > 0 && <p className="hx-note hx-ansi-removed">{t("untrusted.cutLog", { count: clipped.cut })}</p>}
      <pre className={className ? `hx-log ${className}` : "hx-log"} tabIndex={0} aria-label={label}>
        {parsed.spans.map((s, i) => {
          const cls = [
            s.color && `hx-ansi-${s.color}`,
            s.bold && "hx-ansi-bold",
            s.dim && "hx-ansi-dim",
            s.underline && "hx-ansi-underline",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <span key={i} className={cls || undefined}>
              <Parts parts={visibleParts(s.text, true)} />
            </span>
          );
        })}
      </pre>
      {parsed.removed > 0 && (
        <p className="hx-note hx-ansi-removed">{t("untrusted.removed", { count: parsed.removed })}</p>
      )}
    </>
  );
}
