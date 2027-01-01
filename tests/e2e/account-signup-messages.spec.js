const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const WEAK = "بۇ پارول بەك ئاددىي، ئاسان تېپىۋالغىلى بولىدۇ. باشقا پارول تاللاڭ.";
const SHORT = "پارول كەم دېگەندە 8 ھەرپ ياكى بەلگە بولسۇن.";
const SOON = "بىر مىنۇتتىن كېيىن قايتا سىناڭ.";
const UNCONFIRMED = "ئېلخەت جەزملەنمىگەن.";
const CREATED = "ئەزالىق قۇرۇلدى.";
const EMAIL = "reader@example.com";

function answer(route, status, body) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" },
    body: JSON.stringify(body),
  });
}

async function stub(page, path, handler) {
  await page.route(`**/auth/v1/${path}**`, (route) => {
    if (route.request().method() === "OPTIONS") return answer(route, 200, {});
    return handler(route);
  });
}

async function submitSignup(page) {
  await page.locator("#tabSignup").click();
  await page.locator("#signupName").fill("Reader");
  await page.locator("#signupEmail").fill(EMAIL);
  await page.locator("#signupPassword").fill("long-enough-password");
  await page.locator("#signupConfirm").fill("long-enough-password");
  await page.locator("#signupForm button[type='submit']").click();
}

test.describe("account sign-up messages", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
    await page.goto("/account.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginForm")).toBeVisible();
    await expect(page.locator("#resendBox")).toBeHidden();
  });

  test("the password rule is shown beside the field before sending", async ({ page }) => {
    await page.locator("#tabSignup").click();
    await expect(page.locator("#signupForm small")).toHaveText(SHORT);
  });

  const refusals = [
    ["a guessable password", 422, { code: 422, error_code: "weak_password", msg: "Password is known to be weak and easy to guess, please choose a different one.", weak_password: { reasons: ["pwned"] } }, WEAK],
    ["a short password", 422, { code: 422, error_code: "weak_password", msg: "Password should be at least 8 characters.", weak_password: { reasons: ["length"] } }, SHORT],
    ["asking again too soon", 429, { code: 429, error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 41 seconds." }, SOON],
  ];
  for (const [name, status, body, text] of refusals) {
    test(`${name} is explained in Uyghur`, async ({ page }) => {
      await stub(page, "signup", (route) => answer(route, status, body));
      await submitSignup(page);
      await expect(page.locator("#authStatus")).toHaveText(text);
      await expect(page.locator("#resendBox")).toBeHidden();
    });
  }

  test("after signing up the email can be sent again with a one-time code link", async ({ page }) => {
    await stub(page, "signup", (route) => answer(route, 200, { id: "00000000-0000-0000-0000-000000000001", email: EMAIL, identities: [{}] }));
    const sent = [];
    await stub(page, "resend", (route) => {
      sent.push({ url: route.request().url(), body: route.request().postDataJSON() });
      return answer(route, 200, {});
    });
    await submitSignup(page);
    await expect(page.locator("#authStatus")).toContainText(CREATED);
    await page.locator("#resendConfirm").click();
    await expect(page.locator("#authStatus")).toContainText(UNCONFIRMED);
    await expect(page.locator("#resendConfirm")).toBeDisabled();

    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ type: "signup", email: EMAIL, code_challenge_method: "s256" });
    expect(new URL(sent[0].url).searchParams.get("redirect_to")).toMatch(/\/account\.html$/);
    const matches = await page.evaluate(async (challenge) => {
      const verifier = JSON.parse(localStorage.getItem(`${window.kutadguMemberAuthStorageKey()}-code-verifier`));
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
      return btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") === challenge;
    }, sent[0].body.code_challenge);
    expect(matches).toBe(true);

    await page.locator("#resendCancel").click();
    await expect(page.locator("#resendBox")).toBeHidden();
    await expect(page.locator("#authStatus")).toBeHidden();
  });

  test("signing in before confirming offers the email again", async ({ page }) => {
    await stub(page, "token", (route) => answer(route, 400, { code: 400, error_code: "email_not_confirmed", msg: "Email not confirmed" }));
    await page.locator("#loginEmail").fill(EMAIL);
    await page.locator("#loginPassword").fill("long-enough-password");
    await page.locator("#loginForm button[type='submit']").click();
    await expect(page.locator("#authStatus")).toContainText(UNCONFIRMED);
    await expect(page.locator("#resendBox")).toBeVisible();
  });

  test("tokens in the address from an email link are removed", async ({ page }) => {
    await page.goto("about:blank"); // a hash-only change would not load the page again
    await page.goto("/account.html#access_token=x.y.z&type=signup", { waitUntil: "domcontentloaded" });
    await expect.poll(() => new URL(page.url()).hash).toBe("");
    await expect(page.locator("#loginForm")).toBeVisible();
  });
});
