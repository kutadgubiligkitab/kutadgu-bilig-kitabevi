"use strict";
/**
 * Stops the whole run unless the site under test is this machine's preview server using the fake database.
 * A remote preview, or a preview server started without the fake database, could read the live one.
 */
module.exports = async (config) => {
  const baseURL = String(config.projects[0].use.baseURL || "");
  let marked = "";
  try {
    const response = await fetch(new URL("/__test-backend", baseURL), { redirect: "manual" });
    marked = response.headers.get("x-kutadgu-fake-backend") || "";
  } catch (err) {
    throw new Error(`[e2e] the site under test does not answer (${baseURL}): ${err.message}`);
  }
  if (marked !== "1") {
    throw new Error(`[e2e] refusing to run: ${baseURL} is not the local preview server with the fake database. `
      + "Stop any other server on that port; tests never run against live data.");
  }
  await checkBrowser(config);
};

/*
 * The browser must really reach the fake database, started exactly as the tests start it. The address asked for is a
 * made-up Supabase project, so nothing live can be read even if the browser's proxy setting is ignored.
 */
async function checkBrowser(config) {
  const { chromium } = require("@playwright/test");
  const use = config.projects[0].use;
  const browser = await chromium.launch(use.launchOptions);
  try {
    const context = await browser.newContext({ proxy: use.proxy });
    const page = await context.newPage();
    const answer = await page.goto("https://kutadgu-fake-check.supabase.co/health", { timeout: 15_000 });
    if (!answer || answer.headers()["x-kutadgu-fake-backend"] !== "1") throw new Error("another server answered");
    // a dropped connection is tried again (Playwright retries only that); an answer must still come from the fake database
    const api = await context.request.get("https://kutadgu-fake-check.supabase.co/health", { ignoreHTTPSErrors: true, maxRetries: 2 });
    if (api.headers()["x-kutadgu-fake-backend"] !== "1") throw new Error("another server answered page.request");
  } catch (err) {
    throw new Error(`[e2e] refusing to run: the test browser does not reach the fake database (${err.message.split("\n")[0]}).`);
  } finally {
    await browser.close();
  }
}
