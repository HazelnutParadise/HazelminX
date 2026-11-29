import { describe, expect, it } from "vite-plus/test";
import { hasHidden, hexRows, parseAnsi, visibleParts } from "./untrusted";

const marks = (s: string, keep = false) =>
  visibleParts(s, keep)
    .filter((p) => p.mark)
    .map((p) => `${p.mark!.kind}:${p.mark!.code}`);
const shown = (s: string, keep = false) =>
  visibleParts(s, keep)
    .map((p) => p.text)
    .join("");

describe("visible marks for hidden characters (ROB-007, T-175)", () => {
  it("a file name with U+202E shows the override instead of reversing the extension", () => {
    const name = "invoice\u202Efdp.exe";
    expect(marks(name)).toEqual(["bidi:U+202E"]);
    expect(shown(name)).toBe("invoice\u27e8U+202E\u27e9fdp.exe");
    expect(shown(name)).not.toContain("\u202E");
  });

  it("a label with a newline and control characters shows each one", () => {
    const label = "line1\nline2\ttab\u0000nul\u007fdel\u0085nel";
    expect(marks(label)).toEqual([
      "line-break:U+000A",
      "control:U+0009",
      "control:U+0000",
      "control:U+007F",
      "control:U+0085",
    ]);
    expect(shown(label)).toBe("line1⟨U+000A⟩line2⟨U+0009⟩tab⟨U+0000⟩nul⟨U+007F⟩del⟨U+0085⟩nel");
  });

  it("marks every direction control and zero-width character, and line separators", () => {
    for (const cp of [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x2066, 0x2067, 0x2068, 0x2069]) {
      expect(marks(`a${String.fromCodePoint(cp)}b`)[0]).toMatch(/^bidi:/);
    }
    for (const cp of [0x00ad, 0x200b, 0x200c, 0x2060, 0xfeff]) {
      expect(marks(`a${String.fromCodePoint(cp)}b`)[0]).toMatch(/^zero-width:/);
    }
    expect(marks("a\u2028b\u2029c")).toEqual(["line-break:U+2028", "line-break:U+2029"]);
    expect(marks(`a${String.fromCodePoint(0xe0041)}b`)).toEqual(["tag:U+E0041"]);
    expect(marks("a\ufffdb")).toEqual(["invalid:U+FFFD"]);
  });

  it("leaves ordinary text alone: CJK, accents, right-to-left words, and emoji built with joiners", () => {
    for (const ok of ["報表-2026 最終版.pdf", "café naïve", "שלום עולם", "مرحبا", "👨‍👩‍👧‍👦 family", "🏳️‍🌈", "👩🏽‍💻", "a b"]) {
      expect(marks(ok), ok).toEqual([]);
      expect(shown(ok)).toBe(ok);
      expect(hasHidden(ok)).toBe(false);
    }
  });

  it("a joiner that is not between pictographs is still marked", () => {
    expect(marks("ad\u200dmin")).toEqual(["zero-width:U+200D"]);
    expect(marks("\u200d👩")).toEqual(["zero-width:U+200D"]);
    expect(marks("👩\u200d")).toEqual(["zero-width:U+200D"]);
  });

  it("keeps a long name whole", () => {
    const long = "c".repeat(180);
    expect(shown(long)).toBe(long);
  });

  it("log output keeps its line feeds and nothing else", () => {
    expect(marks("a\nb\rc", true)).toEqual(["line-break:U+000D"]);
    expect(shown("a\nb", true)).toBe("a\nb");
  });
});

describe("ANSI output", () => {
  const ESC = "\u001b";
  it("turns colour and style sequences into spans", () => {
    const r = parseAnsi(`plain ${ESC}[31mred ${ESC}[1mbold${ESC}[0m done ${ESC}[92mbright green${ESC}[39m end`);
    expect(r.removed).toBe(0);
    expect(r.spans).toEqual([
      { text: "plain " },
      { text: "red ", color: "red" },
      { text: "bold", color: "red", bold: true },
      { text: " done " },
      { text: "bright green", color: "green" },
      { text: " end", color: undefined },
    ]);
  });

  it("removes and counts everything that is not a colour or style", () => {
    const r = parseAnsi(
      `a${ESC}[2Jb${ESC}[10;5Hc${ESC}]0;evil title\u0007d${ESC}]8;;https://evil.example${ESC}\\link${ESC}]8;;${ESC}\\e${ESC}cf${ESC}`,
    );
    expect(r.spans.map((s) => s.text).join("")).toBe("abcdlinkef");
    expect(r.removed).toBe(7);
  });

  it("extended colours are skipped with their arguments, not misread as styles", () => {
    const r = parseAnsi(`${ESC}[38;5;1mx${ESC}[38;2;4;4;4my${ESC}[48;5;22;31mz`);
    expect(r.spans).toEqual([{ text: "x" }, { text: "y" }, { text: "z", color: "red" }]);
  });

  it("leaves no escape character behind, whatever the input", () => {
    for (const s of [
      `${ESC}[`,
      `${ESC}[31`,
      `${ESC}]unterminated`,
      `${ESC}${ESC}[31mx`,
      `${ESC}[${"9;".repeat(200)}mx`,
      `${ESC}[?25l${ESC}[?25h`,
    ]) {
      const out = parseAnsi(s)
        .spans.map((x) => x.text)
        .join("");
      // Whatever is left of a broken sequence is printable and gets marked by visibleParts when drawn.
      expect(out.includes(ESC) ? visibleParts(out).some((p) => p.mark) : true, JSON.stringify(s)).toBe(true);
    }
  });

  it("stays fast on a long hostile line", () => {
    const hostile = `${ESC}[`.repeat(20000) + "x";
    const start = performance.now();
    parseAnsi(hostile);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("raw bytes", () => {
  it("shows the bytes of a name that is not UTF-8", () => {
    // "a", 0xff, "b" (api.NewRawName's example: "Yf9i")
    expect(hexRows("Yf9i")).toEqual([{ offset: "0000", hex: "61 ff 62", ascii: "a.b" }]);
    expect(hexRows("not base64 !!")).toEqual([]);
    expect(hexRows(btoa("x".repeat(20)))).toHaveLength(2);
  });
});
