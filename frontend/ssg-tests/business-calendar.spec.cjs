const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);
for (const width of [320, 390, 1280]) {
  test(
    "month, keyboard, exact daily balance and errors at " + width + "px",
    async ({ page }) => {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({
        colorScheme: width === 390 ? "dark" : "light",
      });
      await page.clock.setFixedTime(new Date("2026-12-17T16:10:00Z"));
      let fail = false;
      const group = (date, sum, expense = false) => ({
        day: "2026-12-" + date,
        channel: expense ? "" : "site",
        category: expense ? "rent" : "",
        sales: expense ? 0 : 1,
        quantity: 1,
        amount_rub: String(sum),
      });
      await page.route("**/api/admin/**", (route) => {
        const path = new URL(route.request().url()).pathname.split("/").pop();
        if (path === "finance" && fail)
          return route.fulfill({ status: 503, json: {} });
        const json = {
          session: { username: "calendar", role: "operator" },
          finance: [
            group(18, 372000),
            group(18, 25248, true),
            group(17, 499, true),
            group(16, 500),
            group(15, 500, true),
            group(14, 10),
            group(14, 10, true),
            group(12, "9007199254740991999"),
            group(12, "9007199254740645247", true),
          ],
          calendar: [
            { day: "2026-12-18", total: 3, done: 1 },
            { day: "2026-12-17", total: 1, done: 1 },
            { day: "2026-12-19", total: 2, done: 0 },
          ],
          debts: { items: [], total_rub: "0", filtered_rub: "0" },
        }[path] ?? { items: [], total: 0 };
        return route.fulfill({ json });
      });
      const button = (name) => page.getByRole("button", { name, exact: true });
      await page.goto("/administrator");
      await button("Задачи").click();
      await button("Календарь").click();
      const day = (d) => page.locator('[data-day="2026-12-' + d + '"]');
      await expect(page.getByRole("columnheader")).toHaveText([
        "Пн",
        "Вт",
        "Ср",
        "Чт",
        "Пт",
        "Сб",
        "Вс",
      ]);
      await expect(day(18)).toHaveAccessibleName(/346.752.*Выполнено 1 из 3/);
      await expect(day(18)).toHaveAttribute("aria-current", "date");
      await expect(day(18).locator(".calendar-ring-arc")).toHaveCount(1);
      await expect(day(17).locator(".calendar-ring-complete")).toHaveCount(1);
      await expect(day(19).locator(".calendar-ring-track")).toHaveCount(1);
      await expect(day(20).locator(".calendar-ring")).toHaveCount(0);
      for (const [d, label] of [
        [18, "+347к"],
        [17, "−<1к"],
        [16, "+1к"],
        [15, "−1к"],
        [14, "0"],
        [12, "+347к"],
      ]) {
        expect(
          (await day(d).locator(".calendar-amount").textContent()).replaceAll(
            " ",
            "",
          ),
        ).toBe(label);
      }
      const fits = async () =>
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      await fits();
      await page.screenshot({
        path: ".tmp/month-" + width + ".png",
        fullPage: true,
      });
      await day(18).press("ArrowLeft");
      await expect(day(17)).toBeFocused();
      await day(31).press("ArrowRight");
      await expect(page.locator('[data-day="2027-01-01"]')).toBeFocused();
      await button("Следующий месяц").click();
      await expect(page.locator(".calendar-day")).toHaveCount(28);
      await expect(page.locator(".calendar-week")).toHaveCount(5);
      await button("Предыдущий месяц").click();
      await button("Сегодня").click();
      await expect(day(18)).toHaveAccessibleName(/346.752/);
      fail = true;
      await button("Обновить задачи").click();
      await expect(
        page.getByText("Не удалось загрузить продажи и расходы."),
      ).toBeVisible();
      await expect(day(18).locator(".calendar-amount")).toHaveCount(0);
      fail = false;
      await button("Повторить загрузку").click();
      await expect(day(18)).toHaveAccessibleName(/346.752/);
      await fits();
    },
  );
}
