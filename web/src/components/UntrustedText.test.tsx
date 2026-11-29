import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { initI18n } from "../i18n";
import { AnsiLog, UntrustedName } from "./UntrustedText";

beforeAll(() => {
  initI18n("zh-TW");
});

// A host decides how long its output and its names are. Each of these inputs made the page build one
// element per character before the limits existed (500 000 elements for the first one).
describe("text from a host cannot make the page build an element per character", () => {
  it("one log line of 500 000 direction controls is one mark with its count", () => {
    const { container } = render(<AnsiLog lines={["‮".repeat(500_000)]} />);
    expect(container.querySelectorAll("*").length).toBeLessThan(50);
    expect(container.textContent).toContain("⟨U+202E⟩×200000");
    expect(container.textContent).toContain("前面 300000 個字元未顯示");
  });

  it("two alternating hidden characters stop at the mark limit and the rest is counted", () => {
    const { container } = render(<AnsiLog lines={["‮​".repeat(50_000)]} />);
    expect(container.querySelectorAll(".hx-ctl").length).toBe(501);
    expect(container.textContent).toContain("⟨+99500⟩");
  });

  it("a name of 100 000 characters is drawn to its limit and says how much is left out", () => {
    const { container } = render(<UntrustedName value={"a".repeat(100_000)} />);
    expect(container.textContent!.length).toBeLessThan(2100);
    expect(container.textContent).toContain("後面還有 97952 個字元未顯示");
  });

  it("a cut never splits an emoji in two", () => {
    const { container } = render(<UntrustedName value={"a".repeat(2047) + "\u{1f600}" + "b"} />);
    expect(container.textContent).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(container.textContent).toContain("後面還有 3 個字元未顯示");
  });

  it("an ordinary name and an ordinary log are drawn whole", () => {
    const name = render(<UntrustedName value="web-01.example.internal" />);
    expect(name.container.textContent).toBe("web-01.example.internal");
    const log = render(<AnsiLog lines={["\u001b[31mfailed\u001b[0m", "done"]} />);
    expect(log.container.querySelector("pre")!.textContent).toBe("failed\ndone");
  });
});
