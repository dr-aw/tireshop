const { test, expect } = require("./catalog-admin.cjs");
const { randomUUID } = require("node:crypto");
test("shared tasks, calendar, sale debt and concurrent updates", async ({
  page,
  adminCookies,
}) => {
  await page.context().addCookies(adminCookies);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/administrator");
  const btn = (name, p = page) => p.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const save = async () => {
    await btn("Сохранить", dialog).click();
    await expect(dialog).toHaveCount(0);
  };
  const fits = async () =>
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  await btn("Задачи").click();
  await btn("Новое дело").click();
  await dialog.getByLabel("Что сделать").fill("Проверить поставку");
  await save();
  await btn("Без даты").click();
  await btn("Проверить поставку").click();
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Irkutsk",
  }).format(new Date());
  await dialog.getByLabel("Дата дела").fill(today);
  await dialog.getByLabel("Телефон или мессенджер").fill("+7 (000) 111-22-33");
  await dialog.getByLabel("Источник").fill("Точка");
  await save();
  await btn("Открытые").click();
  await page.getByRole("searchbox").fill("1112233");
  await expect(page.locator('a[href="tel:+70001112233"]')).toBeVisible();
  await fits();
  await page.screenshot({ path: ".tmp/tasks-actual.png", fullPage: true });
  await btn("Календарь").click();
  const cell = page.locator('[data-day="' + today + '"]');
  await expect(cell.locator(".calendar-ring-track")).toHaveCount(1);
  await btn("Выполнить · Проверить поставку").click();
  await expect(cell.locator(".calendar-ring-complete")).toHaveCount(1);
  await btn("Вернуть в работу · Проверить поставку").click();
  await expect(cell.locator(".calendar-ring-track")).toHaveCount(1);
  await expect(btn("Новый долг")).toHaveCount(0);
  await btn("Долги").click();
  await btn("Новый долг").click();
  await dialog.getByLabel("Кто должен").fill("Тестовый должник");
  await dialog.getByLabel("Сколько осталось").fill("36000");
  await dialog.getByLabel("Обещали вернуть").fill(today);
  await save();
  await expect(btn("Тестовый должник")).toBeVisible();
  await page.screenshot({ path: ".tmp/debts-actual.png", fullPage: true });
  await btn("Тестовый должник").click();
  await dialog.getByLabel("Сколько осталось").fill("10000");
  const headers = { "X-Admin-Request": "1", Origin: process.env.BASE_URL };
  const debts = await page.request.post("/api/admin/debts/search", {
    headers,
    data: { query: "Тестовый должник" },
  });
  const { id, version, debtor, opened_on, due_on } = (await debts.json())
    .items[0];
  const update = await page.request.put("/api/admin/debts/" + id, {
    headers,
    data: { version, debtor, opened_on, due_on, balance_rub: 22000 },
  });
  expect(update.ok()).toBe(true);
  await btn("Сохранить", dialog).click();
  await expect(dialog.getByText("Сейчас на сервере")).toBeVisible();
  await expect(dialog.getByLabel("Сколько осталось")).toHaveValue("10000");
  await btn("Заменить ввод данными с сервера").click();
  await expect(dialog.getByLabel("Сколько осталось")).toHaveValue("22000");
  await dialog.getByLabel("Сколько осталось").fill("10000");
  await save();
  await btn("Календарь").click();
  const opened = page.getByRole("region", { name: "Возникли долги" });
  const due = page.getByRole("region", { name: "Обещали вернуть" });
  for (const section of [opened, due])
    await expect(section).toContainText(/10.000/);
  await fits();
  await page.screenshot({ path: ".tmp/day-actual.png", fullPage: true });
  await btn("Тестовый должник", due).click();
  await dialog.getByLabel("Сколько осталось").fill("0");
  await save();
  await expect(opened).toContainText("Погашен");
  await expect(due).not.toContainText("Тестовый должник");
  const sale = await page.request.post("/api/admin/requests", {
    headers,
    data: {
      key: randomUUID(),
      channel: "direct",
      text_item: {
        day: today,
        name: "Поставка для календаря",
        quantity: 1,
        unit_price_rub: 60000,
      },
    },
  });
  expect(sale.ok()).toBe(true);
  const number = (await sale.json()).request_id.slice(0, 8);
  await btn("Обновить задачи").click();
  const summary = page.locator(".calendar-summary dl");
  await expect(summary).not.toHaveAttribute("aria-busy", "true");
  const before = await summary.textContent();
  await btn("Журнал продаж").click();
  await btn(
    "Открыть",
    page.getByRole("row").filter({ hasText: number }),
  ).click();
  await btn("Записать долг").click();
  await expect(dialog.getByLabel("Возник")).toHaveValue(today);
  await expect(dialog.getByLabel("За что должны")).toHaveValue(
    /Поставка для календаря/,
  );
  await dialog.getByLabel("Кто должен").fill("Связанный долг");
  await dialog.getByLabel("Сколько осталось").fill("18000");
  await save();
  await expect(btn("Открыть долг")).toBeVisible();
  await btn("Закрыть").click();
  await btn("Вернуться к календарю").click();
  await expect(btn("Связанный долг", opened)).toBeVisible();
  await expect(summary).toHaveText(before);
  await btn("Продажа № " + number, opened).click();
  await expect(btn("Открыть долг")).toBeVisible();
  await btn("Закрыть").click();
  await expect(cell).toHaveAttribute("aria-current", "date");
  await fits();
});
