// Optional end-to-end check. Only called by workflow.test.js on its loopback test server.
const assert = require("node:assert/strict");
module.exports = async ({ origin, job, resume }) => {
  const browser = await require("playwright-core").chromium.launch({
    channel: "chrome",
    headless: true,
  });
  try {
    const hr = await browser.newPage();
    const publicPage = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const errors = [];
    for (const page of [hr, publicPage]) {
      page.setDefaultTimeout(10000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (route) =>
        route
          .request()
          .url()
          .startsWith(origin + "/")
          ? route.continue()
          : route.abort(),
      );
    }
    await hr.goto(origin);
    await hr.fill("[name=email]", process.env.HR_EMAIL);
    await hr.fill("[name=password]", process.env.HR_PASSWORD);
    await hr.getByText("Sign in", { exact: true }).click();
    await hr.getByText("Total applications", { exact: true }).waitFor();
    await publicPage.goto(origin + "/apply/" + job);
    await publicPage.fill("[name=name]", "Browser applicant");
    await publicPage.fill("[name=email]", "browser@example.org");
    await publicPage.fill("[name=phone]", "+12025550123");
    await publicPage.setInputFiles("[name=resume]", {
      name: "browser.pdf",
      mimeType: "application/pdf",
      buffer: resume,
    });
    await publicPage.getByText("Submit application").click();
    await publicPage.getByText("Application received. Thank you.").waitFor();
    await hr
      .getByText("Browser applicant", { exact: false })
      .first()
      .waitFor({ timeout: 45000 });
    await hr
      .locator("tr")
      .filter({ hasText: "Browser applicant" })
      .first()
      .click();
    await hr.getByText("View extracted text").click();
    await hr.getByText("Original text").waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "Mobile public form, desktop sign-in, automatic dashboard refresh and HR resume view passed",
    );
  } finally {
    await browser.close();
  }
};
