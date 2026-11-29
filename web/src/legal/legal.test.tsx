import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { initI18n } from "../i18n";
import en from "../i18n/locales/en.json";
import zhTW from "../i18n/locales/zh-TW.json";
import { LegalPage } from "./LegalPage";
import data from "./third-party.gen.json";

beforeAll(() => {
  initI18n("zh-TW");
});

/** Every string of a locale file with its dotted key. */
function strings(node: unknown, prefix = ""): [string, string][] {
  if (typeof node === "string") return [[prefix, node]];
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([k, v]) => strings(v, prefix ? `${prefix}.${k}` : k));
  }
  return [];
}

describe("法律與授權 (ticket 095)", () => {
  it("states the licence, that only-or-later is undecided, and the projects HazelminX is built from", () => {
    render(
      <MemoryRouter>
        <LegalPage />
      </MemoryRouter>,
    );
    expect(screen.getByText("HazelminX 以 GNU General Public License, version 3 授權。")).toBeInTheDocument();
    // The open question stays visible as open; the page does not decide it.
    expect(screen.getByText(/目前還沒有決定/)).toBeInTheDocument();
    const sources = screen.getByRole("region", { name: "HazelminX 取材的專案" });
    for (const s of data.sources) {
      const row = within(sources).getByText(s.name).closest("tr")!;
      expect(row).toHaveTextContent(s.licence);
      expect(row).toHaveTextContent(s.version);
      const link = within(row).getByRole("link");
      expect(link).toHaveAttribute("href", s.url);
      // The source repository, opened apart, without handing this page's address over.
      expect(link).toHaveAttribute("rel", "noreferrer noopener");
      expect(link).toHaveAttribute("target", "_blank");
    }
  });

  it("lists every shipped package with its licence, and none without one", async () => {
    render(
      <MemoryRouter>
        <LegalPage />
      </MemoryRouter>,
    );
    const total = data.packages.go.length + data.packages.rust.length + data.packages.npm.length;
    expect(total).toBeGreaterThan(100);
    for (const group of [data.packages.go, data.packages.rust, data.packages.npm]) {
      expect(group.every((p) => p.name && p.version && p.licence)).toBe(true);
    }
    await userEvent.click(screen.getByText(`Go 模組（HazelminX 伺服器）· ${data.packages.go.length} 個`));
    const first = data.packages.go[0]!;
    expect(screen.getByText(first.name).closest("tr")).toHaveTextContent(first.licence);
  });
});

// T-122, UI-010: nothing a user reads names an upstream product or leads to its purchase, sign-in or update
// service. The legal page is the exception the requirement makes, and it takes its names from the generated
// file, not from the locale files.
describe("upstream brands in what users read", () => {
  const BRANDS =
    /1panel|fit2cloud|komodo|periphery|portainer|飞致云|專業版|专业版|pro edition|upgrade to pro|buy now|購買授權/i;
  // 1Panel and Portainer are named where the user chooses to bring an existing installation over or is
  // told another tool manages a resource: those are facts about the user's host, not branding.
  const ALLOWED_KEYS = /(^|\.)(migrate|import|otherTools|controller)(\.|$)/i;

  it.each([
    ["zh-TW", zhTW],
    ["en", en],
  ])("%s has no upstream brand or purchase wording outside migration and controller texts", (_name, locale) => {
    const hits = strings(locale).filter(([key, value]) => BRANDS.test(value) && !ALLOWED_KEYS.test(key));
    expect(hits).toEqual([]);
  });

  it("the check recognises what it is meant to stop", () => {
    for (const bad of ["升級到 1Panel 專業版", "Powered by Komodo", "Upgrade to Pro", "FIT2CLOUD 飞致云"]) {
      expect(BRANDS.test(bad), bad).toBe(true);
    }
    expect(BRANDS.test("HazelminX 伺服器沒有回應")).toBe(false);
  });

  it("no source file of the interface names an upstream product, outside the legal page", () => {
    // Every file that ends up in the bundle, as text. Comments count too: a name in a comment is one step
    // from a name on screen.
    const files = import.meta.glob(["../**/*.{ts,tsx,css}", "../../index.html"], {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const names = Object.keys(files);
    expect(names.length).toBeGreaterThan(100);
    const hits = names.filter(
      (f) =>
        !/\.test\.tsx?$/.test(f) &&
        !f.includes("/legal/") &&
        !f.endsWith("schema.gen.ts") &&
        /1panel|fit2cloud|komodo|飞致云/i.test(files[f]!),
    );
    expect(hits).toEqual([]);
  });

  it("no string links to an upstream site", () => {
    const urls = [...strings(zhTW), ...strings(en)].filter(([, v]) => /https?:\/\//i.test(v));
    expect(urls.filter(([, v]) => /1panel|fit2cloud|komo\.do|moghtech/i.test(v))).toEqual([]);
  });
});
