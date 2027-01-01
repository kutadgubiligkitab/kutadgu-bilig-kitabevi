const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const EXPIRED = "بۇ ئۇلانمىنىڭ ۋاقتى ئۆتۈپ كەتتى. ئېلخەت ۋە پارولىڭىز بىلەن كىرىڭ. پارولىڭىزنى ئۇنتۇغان بولسىڭىز، يېڭى ئۇلانما ئەۋەتىڭ.";
const FORGOT = "پارولنى ئۇنتۇپ قالدىڭىزمۇ؟";
const ERROR = "error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired";
const READER = { id: "11111111-1111-4111-8111-111111111111", aud: "authenticated", role: "authenticated", email: "reader@example.com", created_at: "2026-01-01T00:00:00Z" };

function answer(route, status, body) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" },
    body: JSON.stringify(body),
  });
}

async function stub(page, path, status, body) {
  await page.route(`**/auth/v1/${path}**`, (route) => answer(route, route.request().method() === "OPTIONS" ? 200 : status, body));
}

const storedSession = (page) => page.evaluate(() => localStorage.getItem("kutadgu-member-auth-v1"));

test.beforeEach(async ({ page }) => {
  await H.installReadSafeNetwork(page);
  H.allowLiveCatalogReads(page);
});

test("a dead email link says so, with the way to a new one", async ({ page }) => {
  await stub(page, "recover", 200, {});
  await page.goto(`/account.html?${ERROR}#${ERROR}&sb=`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#authStatus")).toHaveText(EXPIRED);
  await expect(page.locator("#expiredLinkSend")).toHaveText(FORGOT);
  await expect(page.locator("#expiredLinkCancel")).toHaveText("بىكار قىلىش");
  expect(page.url()).not.toContain("error");

  // without an address it asks for one and stays
  await page.locator("#expiredLinkSend").click();
  await expect(page.locator("#loginEmail")).toBeFocused();
  await expect(page.locator("#expiredLinkBox")).toBeVisible();

  await page.locator("#loginEmail").fill(READER.email);
  const sent = page.waitForRequest((request) => request.url().includes("/auth/v1/recover") && request.method() === "POST");
  await page.locator("#expiredLinkSend").click();
  expect((await sent).postDataJSON().email).toBe(READER.email);
  await expect(page.locator("#authStatus")).toHaveText("پارول يېڭىلاش ئۇلانمىسى ئېلخەتكە ئەۋەتىلدى.");
  await expect(page.locator("#expiredLinkBox")).toBeHidden();
});

test("cancel closes it", async ({ page }) => {
  await page.goto(`/account.html#${ERROR}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#expiredLinkBox")).toBeVisible();
  await page.locator("#expiredLinkCancel").click();
  await expect(page.locator("#expiredLinkBox")).toBeHidden();
  await expect(page.locator("#authStatus")).toBeHidden();
});

test("other addresses are left as they are", async ({ page }) => {
  await page.goto("/account.html#signup", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#signupForm")).toBeVisible();
  await expect(page.locator("#expiredLinkBox")).toBeHidden();
  expect(new URL(page.url()).hash).toBe("#signup");
});

for (const [name, query] of [["a dead email link", ERROR], ["any other link error", "error=server_error&error_description=x"]]) {
  test(`${name} does not sign a signed-in reader out`, async ({ page }) => {
    await page.addInitScript((user) => {
      localStorage.setItem("kutadgu-member-auth-v1", JSON.stringify({
        access_token: "test-access", refresh_token: "test-refresh", token_type: "bearer",
        expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user,
      }));
    }, READER);
    await stub(page, "user", 200, READER);
    await page.goto(`/account.html?${query}#${query}`, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#memberEmail")).toHaveText(READER.email);
    await expect(page.locator("#authPanel")).toBeHidden();
    await expect(page.locator("#expiredLinkBox")).toBeHidden();
    await page.waitForTimeout(1500);
    await expect(page.locator("#memberPanel")).toBeVisible();
    expect(await storedSession(page)).toContain("test-refresh");
    expect(page.url()).not.toContain("error");
  });
}

test("a dead password link on the reset page says so and points to a new one", async ({ page }) => {
  await stub(page, "verify", 403, { code: 403, error_code: "otp_expired", msg: "Email link is invalid or has expired" });
  await page.goto("/reset-password.html?type=recovery&next=account&token_hash=old-hash", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#resetStatus")).toContainText(EXPIRED);
  await expect(page.locator("#resetStatus a")).toHaveText(FORGOT);
  await expect(page.locator("#resetStatus a")).toHaveAttribute("href", "/account");
  await expect(page.locator("#newPassword")).toBeDisabled();
});
