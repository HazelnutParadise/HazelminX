/**
 * Text that came from a host or from someone else's input (file names, container labels, job output) is
 * shown complete and safe (ROB-007): characters that hide, reorder or break a line are replaced by a visible
 * mark, and terminal escape sequences in logs become colours or are removed and counted.
 */

export interface TextPart {
  /** Plain text, or the visible mark of one hidden character. */
  text: string;
  /** Set for a mark: what the character is, e.g. "U+202E 由右至左覆寫". */
  mark?: { code: string; kind: MarkKind; count?: number };
}

/** A name longer than this is drawn up to here, with the number of characters left out stated. */
export const NAME_LIMIT = 2048;
/** A log block longer than this is drawn from its end, with the number of characters left out stated. */
export const LOG_LIMIT = 200_000;
/** Marks one piece of text may draw; past it the remaining hidden characters are counted in one mark. */
const MARK_LIMIT = 500;

/**
 * Keeps text drawable: the first `max` UTF-16 units of a name, or the last `max` of a log. A host decides
 * how long its output is, so the page never builds an element per character of it (a 500 000 character
 * line of direction controls did). The cut never splits a surrogate pair.
 */
export function clip(value: string, max: number, keep: "start" | "end"): { text: string; cut: number } {
  if (value.length <= max) return { text: value, cut: 0 };
  if (keep === "start") {
    let end = max;
    const c = value.charCodeAt(end - 1);
    if (c >= 0xd800 && c <= 0xdbff) end--;
    return { text: value.slice(0, end), cut: value.length - end };
  }
  let start = value.length - max;
  const c = value.charCodeAt(start);
  if (c >= 0xdc00 && c <= 0xdfff) start++;
  return { text: value.slice(start), cut: start };
}

export type MarkKind = "control" | "bidi" | "zero-width" | "line-break" | "tag" | "invalid" | "more";

const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
const ZERO_WIDTH = new Set([0x00ad, 0x180e, 0x200b, 0x200c, 0x200d, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0xfeff]);
const PICTO = /\p{Extended_Pictographic}/u;
/** Skin-tone modifiers sit between a pictograph and a joiner without ending the emoji. */
const MODIFIER = /\p{Emoji_Modifier}/u;

function hex(cp: number): string {
  return "U+" + cp.toString(16).toUpperCase().padStart(4, "0");
}

/** The visible mark of a hidden character: its code point in angle brackets, readable at any text size. */
function symbolOf(cp: number): string {
  return `\u27e8${hex(cp)}\u27e9`;
}

function kindOf(cp: number, prev: string, next: string): MarkKind | null {
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return cp === 0x0a || cp === 0x0d ? "line-break" : "control";
  if (cp === 0x2028 || cp === 0x2029) return "line-break";
  if (BIDI.has(cp)) return "bidi";
  if (cp === 0x200d) {
    // A joiner between two pictographs builds one emoji (family, flags with colours); anywhere else it hides.
    return PICTO.test(prev) && PICTO.test(next) ? null : "zero-width";
  }
  if (ZERO_WIDTH.has(cp)) return "zero-width";
  if (cp >= 0xe0000 && cp <= 0xe007f) return "tag";
  if (cp === 0xfffd) return "invalid";
  return null;
}

/**
 * Splits a name into plain text and marks. With `keepLines`, line feeds stay as they are (log output);
 * names never contain a real line break.
 */
export function visibleParts(value: string, keepLines = false): TextPart[] {
  const out: TextPart[] = [];
  const chars = Array.from(value);
  let plain = "";
  let marks = 0;
  let overflow = 0;
  // The last pictograph seen, skipping variation selectors, for the emoji-joiner rule.
  let prevBase = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const cp = ch.codePointAt(0)!;
    let next = chars[i + 1] ?? "";
    if (next === "️") next = chars[i + 2] ?? "";
    const kind = keepLines && cp === 0x0a ? null : kindOf(cp, prevBase, next);
    if (kind === null) {
      plain += ch;
      if (cp !== 0xfe0f && cp !== 0x200d && !MODIFIER.test(ch)) prevBase = ch;
      continue;
    }
    prevBase = "";
    const lastPart = out[out.length - 1];
    // The same hidden character repeated is one mark with its count, not one element per repeat.
    if (!plain && overflow === 0 && lastPart?.mark && lastPart.mark.code === hex(cp)) {
      const count = (lastPart.mark.count ?? 1) + 1;
      lastPart.mark.count = count;
      lastPart.text = `${symbolOf(cp)}\u00d7${count}`;
      continue;
    }
    if (plain) out.push({ text: plain });
    plain = "";
    if (marks >= MARK_LIMIT) {
      // Past the limit every further hidden character is counted in one closing mark; plain text goes on.
      overflow++;
      continue;
    }
    marks++;
    out.push({ text: symbolOf(cp), mark: { code: hex(cp), kind } });
  }
  if (plain) out.push({ text: plain });
  if (overflow > 0) out.push({ text: `\u27e8+${overflow}\u27e9`, mark: { code: "", kind: "more", count: overflow } });
  return out;
}

/** The same marks as `visibleParts`, as one string: for a title, a label or a sentence. Line feeds stay. */
export function visibleText(value: string): string {
  return visibleParts(value, true)
    .map((p) => p.text)
    .join("");
}

/** Whether a name has anything a reader could not see. */
export function hasHidden(value: string): boolean {
  return visibleParts(value).some((p) => p.mark);
}

export type AnsiColor = "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white" | "black";
const COLORS: AnsiColor[] = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

export interface AnsiSpan {
  text: string;
  color?: AnsiColor;
  bold?: boolean;
  dim?: boolean;
  underline?: boolean;
}

export interface AnsiResult {
  spans: AnsiSpan[];
  /** Escape sequences that are not colours or text styles (cursor moves, titles, links) and were removed. */
  removed: number;
}

// CSI: ESC [ parameters intermediates final. OSC: ESC ] … BEL or ESC \. Then any other escape (ESC, optional
// intermediates, one final byte), and last a lone ESC. Runs are capped so a hostile line cannot make the scan
// slow. Built from a string so the source holds no raw control characters.
const ESCAPE = new RegExp(
  [
    "\\u001b\\[([0-9;:<=>?]{0,64})([ -/]{0,8})([@-~])",
    "\\u001b\\][^\\u0007\\u001b]{0,2048}(?:\\u0007|\\u001b\\\\)?",
    "\\u001b[ -/]{0,8}[0-~]",
    "\\u001b",
  ].join("|"),
  "g",
);

/**
 * Turns terminal output into styled spans. Colour and style sequences (SGR) are applied; every other escape
 * sequence is removed and counted. Text that is left still goes through visibleParts when it is drawn.
 */
export function parseAnsi(input: string): AnsiResult {
  const spans: AnsiSpan[] = [];
  let style: Omit<AnsiSpan, "text"> = {};
  let removed = 0;
  let last = 0;
  const push = (text: string) => {
    if (text) spans.push({ text, ...style });
  };
  for (const m of input.matchAll(ESCAPE)) {
    push(input.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[3] !== "m" || m[2]) {
      removed++;
      continue;
    }
    const codes = (m[1] ?? "").split(/[;:]/).map((c) => (c === "" ? 0 : Number(c)));
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (c === 0) style = {};
      else if (c === 1) style = { ...style, bold: true };
      else if (c === 2) style = { ...style, dim: true };
      else if (c === 4) style = { ...style, underline: true };
      else if (c === 22) style = { ...style, bold: undefined, dim: undefined };
      else if (c === 24) style = { ...style, underline: undefined };
      else if (c >= 30 && c <= 37) style = { ...style, color: COLORS[c - 30] };
      else if (c >= 90 && c <= 97) style = { ...style, color: COLORS[c - 90] };
      else if (c === 39) style = { ...style, color: undefined };
      else if (c === 38 || c === 48) {
        // Extended colours carry arguments (5;n or 2;r;g;b); they are skipped, not misread as styles.
        i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
      }
      // Backgrounds and the rest change nothing here.
    }
  }
  push(input.slice(last));
  return { spans, removed };
}

/** Bytes of a base64 RawName.bytes as rows of hex with their printable ASCII, 16 per row. */
export function hexRows(base64: string): { offset: string; hex: string; ascii: string }[] {
  let bin: string;
  try {
    bin = atob(base64);
  } catch {
    return [];
  }
  const rows = [];
  for (let i = 0; i < bin.length; i += 16) {
    const chunk = Array.from(bin.slice(i, i + 16), (c) => c.charCodeAt(0));
    rows.push({
      offset: i.toString(16).padStart(4, "0"),
      hex: chunk.map((b) => b.toString(16).padStart(2, "0")).join(" "),
      ascii: chunk.map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join(""),
    });
  }
  return rows;
}
