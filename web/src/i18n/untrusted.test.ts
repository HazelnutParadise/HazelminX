import { beforeAll, describe, expect, it } from "vite-plus/test";
import i18n, { initI18n } from "./index";

beforeAll(() => {
  initI18n("zh-TW");
});

/** A sentence about something is what people approve, so a name in it must not hide or reorder anything. */
describe("values put into sentences", () => {
  const title = (name: string) => i18n.t("nodes.processes.confirm.terminate", { name });

  it("draws hidden and reordering characters as marks", () => {
    expect(title("nginx\u202Egol.exe")).toBe("結束 nginx⟨U+202E⟩gol.exe？");
    expect(title("ssh\u200Bd")).not.toContain("\u200B");
  });

  it("leaves ordinary text as it is, with no HTML entities and no second translation", () => {
    for (const name of ["a & b <c> \"d\" 'e' /f", "日誌 👩‍💻 👍🏽", "$t(nodes.processes.untouched)", "{{name}}"])
      expect(title(name)).toBe(`結束 ${name}？`);
  });
});
