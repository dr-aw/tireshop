const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

// The catalog scenarios share one login to stay within the real login limit.
// Each page still has its own browser context, table settings and filters.
const catalogTest = test.extend({
  adminCookies: [
    async ({ browser }, use) => {
      const login = await browser.newPage({ baseURL: process.env.BASE_URL });
      await login.goto("/administrator");
      await login.getByLabel("Логин", { exact: true }).fill("browser-admin");
      await login
        .getByLabel("Пароль", { exact: true })
        .fill("synthetic-test-password");
      await login.getByRole("button", { name: "Войти", exact: true }).click();
      await login.getByRole("heading", { name: "Продажи" }).waitFor();
      const cookies = await login.context().cookies();
      await login.close();
      await use(cookies);
    },
    { scope: "worker" },
  ],
  catalogPage: async ({ page, adminCookies }, use) => {
    await page.context().addCookies(adminCookies);
    await page.goto("/administrator");
    await page
      .getByRole("button", { name: "Каталог и остатки", exact: true })
      .click();
    await use(page);
  },
});
module.exports = { test: catalogTest, expect };
