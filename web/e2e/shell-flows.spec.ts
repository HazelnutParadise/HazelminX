import { expect, request, test, type Page } from "@playwright/test";
import { BASE_URL, call, OWNER_STATE } from "./core";
import { seedPrefs } from "./scan";

test.describe("preferences", () => {
  test("defaults: Traditional Chinese, dark mode", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hant-TW");
    await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("首頁");
    const bg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    expect(bg).toBe("rgb(11, 12, 17)");
  });

  test("theme toggle switches mode, keeps it across reloads", async ({ page }) => {
    await page.goto("/");
    const account = page.getByRole("button", { name: /· 擁有者$/ });
    await account.click();
    await page.getByRole("menuitem", { name: "切換成淺色" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe(
      "rgb(246, 247, 249)",
    );
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
    await account.click();
    await page.getByRole("menuitem", { name: "切換成深色" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  });

  test("language switch translates the shell and persists", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/backups");
    await page.getByRole("button", { name: /· 擁有者$/ }).click();
    await page.getByRole("menuitem", { name: "語言 · 繁體中文" }).click();
    await page.getByRole("menuitemradio", { name: "English" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Backups");
    await expect(
      page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Hosts" }),
    ).toBeVisible();
    await expect(page).toHaveTitle("Backups · HazelminX");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Backups");
  });

  test("unknown counts are not shown as zero", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".hx-badge, .hx-count")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/\b0 (個工作|件)/);
  });
});

test.describe("navigation", () => {
  test("sidebar has the nine entries of decision 0037", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "主導覽" });
    // The shell renders once Core has confirmed the session.
    await nav.getByRole("link").first().waitFor();
    const names = await nav.getByRole("link").allInnerTexts();
    expect(names.map((n) => n.trim())).toEqual([
      "首頁",
      "專案",
      "網站",
      "資料庫",
      "主機",
      "容器",
      "排程",
      "更新",
      "備份",
      "監控",
      "安全",
      "活動",
      "擴充功能",
      "設定",
      "說明",
    ]);
    for (const gone of ["Kubernetes", "AI", "API 代理", "物件儲存", "主機服務"])
      await expect(nav.getByRole("link", { name: gone, exact: true })).toHaveCount(0);
  });

  test("current page is marked and nested paths keep their section", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/nodes/hazel-tw-01/files");
    const current = page.getByRole("navigation", { name: "主導覽" }).locator('[aria-current="page"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveText("主機");
  });

  test("sidebar collapses to icons with names and remembers it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    const nav = page.getByRole("navigation", { name: "主導覽" });
    const before = (await nav.boundingBox())!.width;
    await page.getByRole("button", { name: "收合側欄" }).click();
    await expect(page.getByRole("button", { name: "展開側欄" })).toBeVisible();
    await expect.poll(async () => (await nav.boundingBox())!.width).toBeLessThan(80);
    expect(before).toBeGreaterThan(200);
    await expect(nav.getByRole("link", { name: "主機" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "展開側欄" })).toBeVisible();
  });

  test("the entries stand in four groups set off by a gap, in the sidebar and in the phone's panel", async ({
    page,
  }) => {
    /** Entries with more space above them than the entry before has: where a group starts. */
    const starts = () =>
      page
        .getByRole("navigation", { name: "主導覽" })
        .getByRole("link")
        .evaluateAll((els) => {
          const box = els.map((e) => e.getBoundingClientRect());
          const gaps = box.map((b, i) => (i === 0 ? 0 : b.top - box[i - 1]!.bottom));
          const usual = Math.min(...gaps.slice(1));
          return els.filter((_, i) => i > 0 && gaps[i]! >= usual + 5).map((e) => e.textContent!.trim());
        });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    expect(await starts()).toEqual(["專案", "主機", "備份", "擴充功能"]);
    // Collapsed to icons, the groups stay.
    await page.getByRole("button", { name: "收合側欄" }).click();
    await expect(page.getByRole("button", { name: "展開側欄" })).toBeVisible();
    expect(await starts()).toEqual(["專案", "主機", "備份", "擴充功能"]);

    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByRole("button", { name: "主導覽" }).click();
    expect(await starts()).toEqual(["專案", "主機", "備份", "擴充功能"]);
  });

  test("phone: one row on top; the navigation button opens every entry, and Esc, a choice or a press outside close it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/settings");
    const open = page.getByRole("button", { name: "主導覽" });
    const panel = page.getByRole("navigation", { name: "主導覽" });
    await expect(panel).toHaveCount(0);
    // Everything in the top bar shares one row (DESIGN.md 手機頂列).
    const tops = await page
      .locator(".hx-top :is(button, a)")
      .evaluateAll((els) =>
        els.map((e) => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2)),
      );
    expect(new Set(tops).size, JSON.stringify(tops)).toBe(1);

    await open.click();
    const here = panel.getByRole("link", { name: "設定" });
    await expect(here).toHaveAttribute("aria-current", "page");
    // The page you are on is in view even though the list is longer than the screen.
    await expect(here).toBeFocused();
    await expect(here).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(open).toBeFocused();

    await open.click();
    await page.mouse.click(180, 790);
    await expect(panel).toHaveCount(0);

    await open.click();
    await panel.getByRole("link", { name: "主機", exact: true }).click();
    await expect(page).toHaveURL(/\/nodes$/);
    await expect(panel).toHaveCount(0);
  });

  test("old direction-B addresses land on their new page", async ({ page }) => {
    for (const [from, to, h1] of [
      ["/events", "/monitoring", "監控"],
      ["/jobs", "/activity", "活動"],
      ["/iam", "/settings/members", "成員"],
      ["/app-store", "/projects", "專案"],
      ["/storage", "/backups", "備份"],
      ["/terminal", "/nodes", "主機"],
      ["/logs", "/monitoring/logs", "監控"],
      ["/analytics", "/websites", "網站"],
    ] as const) {
      await page.goto(from);
      await expect(page, from).toHaveURL(new RegExp(`${to}$`));
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
    }
  });

  test("an entry that is not built yet says so instead of a blank or error page", async ({ page }) => {
    await page.goto("/backups");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("備份");
    await expect(page.getByText("備份還沒有這個功能")).toBeVisible();
  });

  test("unknown path shows the 404 page inside the shell", async ({ page }) => {
    await page.goto("/no-such-page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("找不到這個頁面");
    await expect(page.getByText("/no-such-page")).toBeVisible();
    await expect(page.getByRole("main").getByRole("button", { name: "搜尋", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "回首頁" }).click();
    await expect(page).toHaveURL(/\/$/);
  });
});

test.describe("top bar layout", () => {
  test("desktop: 54px high, jobs and bell, no global terminal", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    const top = page.locator("header.hx-top");
    expect((await top.boundingBox())!.height).toBe(54);
    await expect(top.getByRole("link", { name: /^進行中的工作/ })).toHaveAttribute("href", "/activity");
    await expect(top.getByRole("link", { name: /^要處理的事/ })).toHaveAttribute("href", "/monitoring");
    await expect(top.getByRole("link", { name: "終端機" })).toHaveCount(0);
  });
});

// Safari moves between links with Option+Tab unless the person turned on "Press Tab to highlight each item";
// plain Tab there only stops at form controls and buttons.
const tabKey = (browserName: string) => (browserName === "webkit" ? "Alt+Tab" : "Tab");

test.describe("keyboard", () => {
  test("first Tab reaches the skip link, which moves focus to main", async ({ page, browserName }) => {
    await page.goto("/");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.keyboard.press(tabKey(browserName));
    const skip = page.getByRole("link", { name: "跳到主要內容" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("main#main")).toBeFocused();
  });

  test("Tab walks every sidebar entry in order, then the collapse button", async ({ page, browserName }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "主導覽" });
    await nav.getByRole("link").first().waitFor();
    const names = (await nav.getByRole("link").allInnerTexts()).map((n) => n.trim());
    await nav.getByRole("link").first().focus();
    for (const name of names) {
      await expect(page.locator(":focus")).toHaveText(name);
      await page.keyboard.press(tabKey(browserName));
    }
    await expect(page.getByRole("button", { name: "收合側欄" })).toBeFocused();
  });

  test("Ctrl/⌘K opens search; Enter goes to the page", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    // The shortcut listener is attached once React has rendered the shell.
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.keyboard.press("ControlOrMeta+k");
    const input = page.getByRole("combobox", { name: "搜尋或下指令" });
    await expect(input).toBeFocused();
    await input.fill("設定");
    await page.keyboard.press("Enter");
    // Settings opens on its first section.
    await expect(page).toHaveURL(/\/settings\/members$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("成員");
  });
});

test("seeded light mode applies before first paint", async ({ page }) => {
  await seedPrefs(page, { mode: "light" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "light");
});

test("crossing the phone breakpoint keeps the page mounted (no lost input)", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto("/settings");
  await page.locator("main h1").waitFor();
  await page.evaluate(() => ((document.querySelector("main h1") as HTMLElement & { _mark?: number })._mark = 1));
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(page.getByRole("button", { name: "主導覽" })).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(page.getByRole("button", { name: "收合側欄" })).toBeVisible();
  expect(await page.evaluate(() => (document.querySelector("main h1") as HTMLElement & { _mark?: number })._mark)).toBe(
    1,
  );
});

test.describe("content column", () => {
  /** Left edges of the page's blocks, rounded; the wide tables reach past the column on purpose and are inside one. */
  const lefts = (page: Page) =>
    page
      .locator("main > *")
      .evaluateAll((els) => [
        ...new Set(els.filter((e) => e.clientHeight > 0).map((e) => Math.round(e.getBoundingClientRect().left))),
      ]);

  for (const width of [1440, 360]) {
    test(`every block of a page starts on the same line @${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const path of ["/nodes", "/projects", "/settings/members", "/settings/connections", "/activity"]) {
        await page.goto(path);
        await page.locator("main h1").first().waitFor();
        await page.waitForLoadState("networkidle");
        expect(await lefts(page), path).toHaveLength(1);
      }
    });
  }

  test("a table's first column starts under its section's heading", async ({ page }) => {
    await page.goto("/settings/members");
    const head = page.getByRole("heading", { level: 2 }).first();
    const cell = page.getByRole("columnheader").first();
    await cell.waitFor();
    const x = (l: typeof head) =>
      l.evaluate((e) => {
        const r = document.createRange();
        r.selectNodeContents(e);
        return r.getBoundingClientRect().left;
      });
    expect(Math.abs((await x(head)) - (await x(cell)))).toBeLessThan(2);
  });

  test("the add-host wizard shows its steps in one row, after another page's styles have loaded too", async ({
    page,
  }) => {
    await page.goto("/projects");
    await page.locator("main h1").first().waitFor();
    await page.goto("/nodes/new");
    await page.locator(".hx-steps > li").first().waitFor();
    const tops = await page
      .locator(".hx-steps > li")
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(tops).toHaveLength(4);
    expect(new Set(tops).size).toBe(1);
  });

  test("a hostile project name stays text in the path above the title and does not widen a phone page", async ({
    page,
  }) => {
    const owner = await request.newContext({ baseURL: BASE_URL, storageState: OWNER_STATE });
    const displayName = `<img src=x onerror=window.__x=1>${"W".repeat(60)}`;
    const r = (await call(owner, "POST", "/projects", {
      name: `hostile-${Date.now().toString(36)}`,
      displayName,
      description: "",
    })) as { project: { id: string } };
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/projects/${r.project.id}`);
    const here = page.locator('.hx-crumbs [aria-current="page"]');
    await expect(here).toContainText("<img src=x onerror=window.__x=1>");
    expect(await page.evaluate(() => (window as { __x?: number }).__x)).toBeUndefined();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await owner.dispose();
  });
});
