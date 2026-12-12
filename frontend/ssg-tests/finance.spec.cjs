const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);
for (const width of [1280, 320, 390])
  test("finance periods and chart drilldown at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
    await page.clock.setFixedTime(new Date("2026-12-12T10:00:00Z"));
    const groups = [];
    for (let i = 1; i <= 12; i++) {
      const day = "2026-12-" + String(i).padStart(2, "0");
      if (i !== 5)
        groups.push({
          day,
          amount_rub: String((((i * 47) % 15) + 2) * 12500),
          channel: ["site", "avito", "drom", "direct"][i % 4],
          category: "",
          sales: 2,
          quantity: 6,
        });
      if (i % 3)
        groups.push({
          day,
          amount_rub: String((((i * 23) % 11) + 1) * 3700),
          category: ["rent", "fees", "shipping", "purchase"][i % 4],
          channel: "",
          sales: 0,
          quantity: 0,
        });
    }
    let query, requestFilters;
    await page.route("**/api/admin/**", (route) => {
      const { pathname, searchParams: q } = new URL(route.request().url());
      if (pathname.endsWith("session"))
        return route.fulfill({
          json: { role: "operator", username: "tester" },
        });
      if (pathname.endsWith("finance")) {
        query = q;
        return route.fulfill({
          json: groups.filter(
            (g) => g.day >= q.get("from") && g.day <= q.get("to"),
          ),
        });
      }
      if (pathname.endsWith("expenses"))
        return route.fulfill({
          json: {
            items: [
              {
                id: "1",
                author: "another",
                day: "2026-12-11",
                amount_rub: 1250,
                category: "shipping",
                comment: "Тестовый расход",
              },
            ],
            has_more: false,
          },
        });
      requestFilters = q;
      return route.fulfill({ json: { items: [], created_count: 0 } });
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.goto("/administrator");
    await button("Финансы").click();
    const panel = page.locator(".finance");
    const mode = panel.getByRole("group", { name: "Показатели" });
    await expect(panel.locator(".fin-trend")).toBeVisible();
    await expect(panel.locator(".fin-stats")).toContainText("Сделок 22");
    await page.screenshot({
      path: test.info().outputPath("finance-" + width + ".png"),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width < 700) {
      await button("Предыдущие даты").click();
      await expect(button("Следующие даты")).toBeEnabled();
      await button("Следующие даты").click();
      await expect(panel.locator(".fin-bars button").last()).toContainText(
        "12.12",
      );
    }
    await mode.getByText("Расходы").click();
    await expect(panel.locator(".fin-metrics")).not.toContainText("Выручка");
    await expect(panel.locator(".fin-bars i:not(.out)")).toHaveCount(0);
    await mode.getByText("Продажи").click();
    await expect(panel.locator(".fin-bars i.out")).toHaveCount(0);
    await mode.getByText("Всё").click();
    for (const [preset, start, end] of [
      ["Прошлая неделя", "2026-11-30", "2026-12-06"],
      ["Эта неделя", "2026-12-07", "2026-12-12"],
      ["Вчера", "2026-12-11", "2026-12-11"],
      ["Сегодня", "2026-12-12", "2026-12-12"],
      ["Этот месяц", "2026-12-01", "2026-12-12"],
    ]) {
      await button(preset).click();
      await expect.poll(() => query.get("from")).toBe(start);
      expect(query.get("to")).toBe(end);
    }
    await button("Фильтры").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Дата начала").fill("2026-12-05");
    await dialog.getByLabel("Дата окончания").fill("2026-12-08");
    await dialog.getByLabel("Канал продаж").selectOption("drom");
    await button("Применить фильтры").click();
    await expect(panel.locator(".fin-bars button")).toHaveCount(4);
    await panel.locator(".fin-bars button").first().click();
    await expect(panel.locator(".fin-readout")).toContainText("5 дек");
    await expect(panel.locator(".fin-readout .fin-green")).toContainText(
      "0 руб.",
    );
    await panel
      .locator(".fin-breakdown button")
      .filter({ hasText: "Дром" })
      .click();
    await expect(button("Вернуться к финансам")).toBeVisible();
    expect(Object.fromEntries(requestFilters)).toMatchObject({
      channel: "drom",
      status: "delivered",
      from: "2026-12-05",
      to: "2026-12-08",
    });
    await button("Вернуться к финансам").click();
    await button("Журнал расходов").click();
    await expect(panel.locator(".fin-list")).toContainText("Тестовый расход");
    await expect(button("Отменить расход")).toHaveCount(0);
    await button("Обзор").click();
    await button("Фильтры").click();
    await dialog.getByLabel("Дата начала").fill("2026-01-01");
    await button("Применить фильтры").click();
    await expect(panel.getByText("Динамика по месяцам")).toBeVisible();
    await panel.getByText("По дням", { exact: true }).click();
    await expect(panel.locator(".fin-days tbody tr")).toHaveCount(342);
  });
