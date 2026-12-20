const { test, expect } = require("./legacy-engine-test");

const viewports = [
  { width: 390, height: 800, label: "phone" },
  { width: 1280, height: 900, label: "desktop" }
];
const schemes = ["light", "dark"];

async function openInsights(page) {
  await page.addInitScript(() => {
    window.__kutadguSkipAdminAuth = true;
    window.__kutadguAdminPreviewBooks = [];
    window.__kutadguExposeAnalyticsRender = true;
  });
  await page.goto("/admin", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboardPanel")).toBeVisible();
  const select = page.locator("#adminSectionSelect");
  if (await select.isVisible()) await select.selectOption("insights");
  else await page.locator('[data-admin-section="insights"]').click();
  await expect(page.locator("#analyticsManagement")).toBeVisible();
}

async function paintSample(page) {
  await page.evaluate(() => {
    const Core = window.KutadguAnalyticsCore;
    const now = new Date("2026-10-06T09:00:00Z");
    const end = Core.istanbulDate(now);
    const days = [];
    for (let i = 6; i >= 0; i -= 1) days.push(Core.addCalendarDays(end, -i));
    const described = Core.describeAnalytics({
      schema_version: 2,
      page_views: 7244,
      book_views: 1561,
      cart_adds: 235,
      whatsapp_clicks: 9,
      top_books: [{ book_id: "15", title: "كىتاب", views: 4 }],
      zero_searches: [],
      visitors: {
        today: { status: "complete", visitors: 99 },
        yesterday: { status: "complete", visitors: 99 },
        period: { status: "complete", visitors: 99 },
        daily: days.map((date) => ({ date, status: "complete", visitors: 99 }))
      },
      verified_visits: {
        version: 1,
        metric: "verification_passed_browser_visits",
        window_hours: 3,
        today: { date: end, status: "complete", visits: 3 },
        yesterday: { date: Core.addCalendarDays(end, -1), status: "unavailable", visits: null },
        period: { status: "partial", visits: 5 },
        daily: days.map((date, index) => {
          if (index === 6) return { date, status: "complete", visits: 3 };
          if (index === 5) return { date, status: "unavailable", visits: null };
          if (index === 4) return { date, status: "zero", visits: 0 };
          if (index === 3) return { date, status: "partial", visits: 2 };
          return { date, status: "zero", visits: 0 };
        })
      },
      counted_visits: {
        version: 1,
        window_hours: 3,
        today: { date: end, status: "complete", visits: 11 },
        yesterday: { date: Core.addCalendarDays(end, -1), status: "complete", visits: 11 },
        period: { status: "complete", visits: 11 },
        daily: days.map((date) => ({ date, status: "complete", visits: 11 }))
      }
    }, now);
    window.__kutadguRenderAnalytics(described, { shownDays: 30 });
  });
}

for (const viewport of viewports) {
  for (const scheme of schemes) {
    
  }
}

test("a legacy payload keeps visit counts unavailable and event totals visible", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openInsights(page);
  await page.evaluate(() => {
    const described = window.KutadguAnalyticsCore.describeAnalytics({
      page_views: 10,
      book_views: 4,
      cart_adds: 0,
      whatsapp_clicks: 1,
      top_books: [],
      zero_searches: [],
      counted_visits: {
        today: { status: "complete", visits: 8 },
        yesterday: { status: "complete", visits: 8 },
        period: { status: "complete", visits: 8 },
        daily: []
      }
    }, new Date("2026-10-06T09:00:00Z"));
    window.__kutadguRenderAnalytics(described, { shownDays: 30 });
  });
  await expect(page.locator("#analyticsVisitorsToday")).toHaveText("—");
  await expect(page.locator("#analyticsLegacyVisits")).toContainText("8");
  await expect(page.locator("#analyticsVisitorsYesterday")).toHaveText("—");
  await expect(page.locator("#analyticsVisitorsPeriod")).toHaveText("—");
  await expect(page.locator("#analyticsBookViews")).toHaveText("4");
  await expect(page.locator("#analyticsCartAdds")).toHaveText("0");
  await expect(page.locator("#analyticsWhatsapp")).toHaveText("1");
  await expect(page.locator("#analyticsVisitorChart .admin-analytics-chart-col strong")).toHaveText(["—", "—", "—", "—", "—", "—", "—"]);
});
