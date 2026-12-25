import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

export type Mode = "dark" | "light";
export type Lang = "zh-TW" | "en";

/** Seeds the same localStorage keys public/boot.js reads, before any page script runs. */
export async function seedPrefs(page: Page, prefs: { mode?: Mode; lang?: Lang; sidebar?: "open" | "collapsed" }) {
  await page.addInitScript((p) => {
    if (sessionStorage.getItem("hx.e2e.seeded")) return;
    sessionStorage.setItem("hx.e2e.seeded", "1");
    if (p.mode) localStorage.setItem("hx.mode", p.mode);
    if (p.lang) localStorage.setItem("hx.lang", p.lang);
    if (p.sidebar) localStorage.setItem("hx.sidebar", p.sidebar);
  }, prefs);
}

/**
 * Waits until nothing on the page is moving or about to: fonts are loaded and, for several frames in a row,
 * no animation runs and no popup is at the start or the end of one. One look is not enough: a popup is put on
 * the page see-through, and its fade only begins a frame later, so that first frame has no running animation.
 * The turning mark of a running state never ends, so only animations that do are waited for.
 */
export async function settled(page: Page): Promise<void> {
  const moving = await page.evaluate(async () => {
    await document.fonts.ready;
    const now = () => [
      ...[...document.querySelectorAll("[data-starting-style], [data-ending-style]")].map(
        (el) => `${el.tagName.toLowerCase()}.${el.className} about to animate`,
      ),
      ...document
        .getAnimations()
        .filter((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity)
        .map((a) => (a instanceof CSSTransition ? a.transitionProperty : a.id || "animation")),
    ];
    const until = performance.now() + 10_000;
    for (let quiet = 0; quiet < 6;) {
      await new Promise(requestAnimationFrame);
      const m = now();
      quiet = m.length ? 0 : quiet + 1;
      if (m.length && performance.now() > until) return m.slice(0, 5);
    }
    return [];
  });
  if (moving.length) throw new Error(`the page did not settle within 10 s: ${moving.join("; ")}`);
}

/** WCAG 2.1 A/AA through axe-core: contrast (with real composited backgrounds), names, lang, landmarks. */
export async function axeViolations(page: Page): Promise<string[]> {
  // Not in Firefox: after axe-core 4.14 has scanned a form, Playwright's Firefox 159 loses the page's process
  // on the next fill ("Page crashed", signal 11), on macOS and on the CI's Linux alike. The cause is not known.
  // The rules do not depend on the engine, and the Chromium and WebKit runs apply them; the layout and contrast
  // checks below still run in Firefox (ticket 096).
  if (page.context().browser()?.browserType().name() === "firefox") return [];
  // Base UI's focus guards are left out: in Safari the library gives these two empty, invisible elements at
  // the edges of a dialog role="button" so that VoiceOver can land on them and be sent back inside. They have
  // no name by design, and the panel cannot change them (ticket 096, design gaps).
  const r = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .exclude("[data-base-ui-focus-guard]")
    .analyze();
  return r.violations.flatMap((v) =>
    v.nodes.map((n) => `${v.id}: ${n.target.join(" ")} — ${n.failureSummary?.split("\n")[1] ?? ""}`),
  );
}

/**
 * Text contrast computed directly: every element with its own visible text against the composited
 * background of its ancestors. axe marks text over pseudo-elements or color-mix() fills as "incomplete"
 * rather than failing it (it missed Kumo's white-on-hazel primary button), so this check fills that gap.
 * Only disabled controls are exempt (WCAG 1.4.3 inactive components); opacity is multiplied into the text color.
 */
export async function contrastIssues(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const cv = document.createElement("canvas");
    cv.width = cv.height = 1;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (top: number[], bottom: number[]) => {
      const a = top[3];
      return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat(1);
    };
    const lum = (c: number[]) => {
      const [r, g, b] = c.slice(0, 3).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const text = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent!.trim());
      if (!text) continue;
      const cs = getComputedStyle(el);
      // Measure the text itself: wrappers with display: contents have no box of their own.
      const range = document.createRange();
      range.selectNodeContents(text);
      let r = range.getBoundingClientRect();
      if (cs.visibility === "hidden" || r.width === 0 || r.height === 0) continue;
      if (el.closest("[disabled], [aria-disabled='true'], [hidden]")) continue;
      let opacity = 1;
      for (let p: HTMLElement | null = el; p; p = p.parentElement) opacity *= parseFloat(getComputedStyle(p).opacity);
      // Hit-testing only works inside the viewport: bring the text into view first.
      if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) {
        el.scrollIntoView({ block: "center", inline: "center" });
        r = range.getBoundingClientRect();
      }
      // What is painted under the text: the hit-test stack below the element at its center. It includes
      // absolutely positioned siblings (Kumo paints button gradients on a sibling span) and skips anything
      // stacked on top of the text (a sticky bar covering it).
      const hits = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2) as HTMLElement[];
      const at = hits.findIndex((n) => n === el || n.contains(el) || el.contains(n));
      const stack = at === -1 ? [] : hits.slice(at).filter((n) => n !== el && !el.contains(n));
      if (!stack.length) for (let p = el.parentElement; p; p = p.parentElement) stack.push(p);
      const layers: number[][] = [];
      // Gradient fills are checked against every color stop: worst case wins.
      let stops: number[][] = [];
      let unknown = false;
      for (const p of [el, ...stack]) {
        const ps = getComputedStyle(p);
        if (ps.backgroundImage !== "none" && !stops.length) {
          const found = ps.backgroundImage.match(
            /(?:rgba?|oklch|oklab|lab|lch|hsla?|color)\([^()]*\)|#[0-9a-f]{3,8}\b/gi,
          );
          if (found && !/url\(/.test(ps.backgroundImage)) stops = found.map(rgba);
          else unknown = true;
        }
        const bg = rgba(ps.backgroundColor);
        if (bg[3] > 0) layers.push(bg);
        if (bg[3] >= 1) break;
      }
      if (unknown) continue;
      let base = [255, 255, 255, 1];
      for (const l of layers.reverse()) base = over(l, base);
      const size = parseFloat(cs.fontSize);
      const large = size >= 24 || (size >= 18.66 && parseInt(cs.fontWeight) >= 700);
      for (const bg of stops.length ? stops.map((s) => over(s, base)) : [base]) {
        const c = rgba(cs.color);
        const fg = over([c[0], c[1], c[2], c[3] * opacity], bg);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        const ratio = (a + 0.05) / (b + 0.05);
        if (ratio < (large ? 3 : 4.5)) {
          out.push(`CONTRAST ${ratio.toFixed(2)}: ${el.textContent!.trim().slice(0, 30)}`);
          break;
        }
      }
    }
    return [...new Set(out)];
  });
}

/**
 * Touch targets (DESIGN.md: ≥ 44px on phones, ≥ 24px on desktop), page overflow, clipped text,
 * and untranslated i18n keys. Port of the checks in design/tools/scan_layout.py plus target size.
 */
export async function layoutIssues(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const w = window.innerWidth;
    const min = w < 768 ? 44 : 24;
    const label = (el: Element) =>
      (el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.tagName)
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 40);
    const visible = (el: Element) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0 && r.height > 0;
    };
    for (const el of document.querySelectorAll(
      "a[href], button, input, select, textarea, summary, [role=button], [role=tab], [role=menuitem]",
    )) {
      if (!visible(el) || el.closest("[inert]")) continue;
      // Base UI's mirror inputs (checkbox, select) are hidden from assistive tech and the tab order;
      // the control people press is the element next to them.
      if (el.getAttribute("aria-hidden") === "true" && el.getAttribute("tabindex") === "-1") continue;
      const r = el.getBoundingClientRect();
      // A control clipped to one pixel is there for screen readers only (Base UI's "Dismiss" in a popup);
      // nobody can point at it, so it is not a pointer target.
      if (r.width <= 1 && r.height <= 1) continue;
      if (r.width < min - 0.5 || r.height < min - 0.5)
        out.push(`TARGET ${Math.round(r.width)}×${Math.round(r.height)} <${min}: ${label(el)}`);
    }
    if (document.documentElement.scrollWidth > w) {
      // Name what sticks out: the innermost elements whose right edge is past the viewport.
      // Content inside a box that scrolls or clips sideways does not widen the page.
      const contained = (el: Element) => {
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement)
          if (getComputedStyle(p).overflowX !== "visible") return true;
        return false;
      };
      const past = [...document.querySelectorAll("body *")].filter(
        (el) => visible(el) && el.getBoundingClientRect().right > w + 0.5 && !contained(el),
      );
      const innermost = past.filter((el) => !past.some((o) => o !== el && el.contains(o))).slice(0, 3);
      const who = innermost.map(
        (el) =>
          `${el.tagName.toLowerCase()}.${el.className} "${label(el)}" →${Math.round(el.getBoundingClientRect().right)}`,
      );
      out.push(`PAGE-OVERFLOW +${document.documentElement.scrollWidth - w}: ${who.join("; ")}`);
    }
    for (const el of document.querySelectorAll("header *, main *, nav *, [role=status] *")) {
      if (!visible(el) || !el.textContent?.trim()) continue;
      const cs = getComputedStyle(el);
      const clips = cs.overflow === "hidden" || cs.overflowX === "hidden" || cs.overflowX === "clip";
      if (clips && el.scrollWidth > el.clientWidth + 2 && el.children.length === 0) out.push(`CLIP: ${label(el)}`);
    }
    // Tables scroll sideways only below 1024 px (DESIGN.md 表格), and no row action may sit outside its panel.
    for (const wrap of document.querySelectorAll(".hx-table-wrap")) {
      if (!visible(wrap)) continue;
      if (w >= 1024 && wrap.scrollWidth > wrap.clientWidth + 1)
        out.push(`HSCROLL table +${wrap.scrollWidth - wrap.clientWidth}`);
      const box = wrap.getBoundingClientRect();
      for (const el of wrap.querySelectorAll("a[href], button")) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.right > box.right + 1 || r.left < box.left - 1) out.push(`OFFSCREEN action: ${label(el)}`);
      }
    }
    // An open dialog must be the topmost thing along its top edge: the sticky top bar once painted over it on phones.
    for (const d of document.querySelectorAll("[role=dialog]")) {
      if (!visible(d)) continue;
      const r = d.getBoundingClientRect();
      for (const x of [r.left + 12, r.left + r.width / 2, r.right - 12]) {
        const hit = document.elementFromPoint(x, Math.max(r.top, 0) + 8);
        if (hit && !d.contains(hit)) {
          out.push(`COVERED dialog "${label(d)}" by ${hit.tagName.toLowerCase()}.${[...hit.classList].join(".")}`);
          break;
        }
      }
    }
    const text = document.body.innerText;
    const key = text.match(
      /\b(app|nav|navGroup|shell|hostBar|saveBar|componentDown|page|notFound|crash|raw|errors|kumo|auth|account|roles|nodes)\.[a-zA-Z_]+\b/,
    );
    if (key) out.push(`I18N-KEY: ${key[0]}`);
    return [...new Set(out)];
  });
}

/**
 * Page errors and console errors seen while the test runs. Signed-out screens ask Core who is signed in
 * and get the expected 401, which Chromium logs as a failed resource; `signedOut` ignores exactly that.
 */
/**
 * A request cut off by a navigation is not an error, but two engines log it as one:
 * - WebKit: "… cannot load <url> due to access control checks." The requests here go to the page's own
 *   origin, where no access control check applies, so for a same-origin URL the line only says "cancelled".
 * - Firefox: "downloadable font: download failed (…): status=2152398850 source: <url>". That status is
 *   NS_BINDING_ABORTED, the request being aborted; any other status is a real failure.
 * A URL on another origin is still reported.
 */
export function isCancelledFetchNoise(text: string, pageUrl: string): boolean {
  const webkit = text.endsWith("due to access control checks.");
  const firefox = text.includes("downloadable font: download failed") && text.includes("status=2152398850 ");
  if (!webkit && !firefox) return false;
  // The URL arrives with or without its scheme ("http://localhost:5173/…" or "/localhost:5173/…").
  const hosts = [...text.matchAll(/\/([a-z0-9.-]+(?::\d+)?)\/(?:management|node_modules|assets|src)\//gi)].map(
    (m) => m[1],
  );
  return hosts.length > 0 && hosts.every((h) => h === new URL(pageUrl).host);
}

export function watchErrors(page: Page, { signedOut = false }: { signedOut?: boolean } = {}): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    if (!isCancelledFetchNoise(e.message, page.url())) errors.push(e.message);
  });
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (signedOut && m.text().includes("status of 401")) return;
    if (isCancelledFetchNoise(m.text(), page.url())) return;
    errors.push(m.text());
  });
  return errors;
}

/** The three scans every screen must pass. */
export async function scanIssues(page: Page): Promise<string[]> {
  // A theme switch animates colours, a popup fades in, and a viewport change re-renders the shell on the next
  // frames: measuring before all that ended reads in-between values.
  await settled(page);
  // Layout first: axe and the contrast probe scroll elements into view, which moves sticky bars out of the way.
  const layout = await layoutIssues(page);
  return [...(await axeViolations(page)), ...(await contrastIssues(page)), ...layout];
}
