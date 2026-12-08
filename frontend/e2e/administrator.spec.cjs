const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

test("requests tab hides the counter when no requests are created", async ({
  page,
}) => {
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({ json: { username: "browser-admin" } }),
  );
  await page.route("**/api/admin/requests?offset=0", (route) =>
    route.fulfill({ json: { items: [], created_count: 0 } }),
  );
  const loaded = page.waitForResponse("**/api/admin/requests?offset=0");
  await page.goto("/administrator");
  await loaded;
  await expect(page.getByRole("button", { name: /^Заявки/ })).toBeEnabled();
  await expect(
    page.getByRole("button", { name: /^Заявки/ }),
  ).toHaveAccessibleName("Заявки");
});

test("administrator edits stock and request, dispatches once and retains history", async ({
  page,
  request,
}) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/administrator");
  await page.getByLabel("Логин", { exact: true }).fill("browser-admin");
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("synthetic-test-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Заявки покупателей" }),
  ).toBeVisible();
  const requestsTab = page.getByRole("button", { name: /^Заявки(?: |$)/ });
  const initialList = await page.request.get("/api/admin/requests");
  expect(initialList.ok()).toBe(true);
  const { created_count: initialCount } = await initialList.json();
  const tabName = (count) => (count > 0 ? `Заявки (${count})` : "Заявки");
  await expect(requestsTab).toHaveAccessibleName(tabName(initialCount));
  await page
    .getByRole("button", { name: "Каталог и остатки", exact: true })
    .click();
  const row = page
    .getByRole("row")
    .filter({ hasText: "Browser synthetic tyre" });
  await row.getByRole("button", { name: "Изменить" }).click();
  await page.getByLabel("Текущий остаток, шт.").fill("8");
  await page.getByRole("button", { name: "Сохранить товар" }).click();
  await expect(page.locator(".admin-notice")).toHaveText("Товар сохранён");

  const response = await request.post("/api/requests", {
    headers: { "Idempotency-Key": "00000000-0000-4000-8000-000000000090" },
    data: {
      customer_name: "Admin Browser Buyer",
      phone: "+79000000000",
      comment: "<script>window.injected = true</script>",
      items: [
        {
          product_id: "00000000-0000-4000-8000-000000000000",
          quantity: 2,
          expected_unit_price_rub: 18000,
        },
      ],
    },
  });
  expect(response.status()).toBe(201);
  await requestsTab.click();
  await expect(requestsTab).toHaveAccessibleName(tabName(initialCount + 1));
  await page
    .getByRole("row")
    .filter({ hasText: "Admin Browser Buyer" })
    .getByRole("button", { name: "Открыть" })
    .click();
  const editor = page.locator(".admin-editor");
  await expect(editor).toContainText("<script>window.injected = true</script>");
  expect(await page.evaluate(() => window.injected)).toBeUndefined();
  await page
    .getByRole("spinbutton", { name: "Количество: Browser synthetic tyre" })
    .fill("3");
  await page
    .getByLabel("Комментарий сотрудника", { exact: false })
    .fill("Уточнено по телефону");
  await page.getByRole("button", { name: "Сохранить заявку" }).click();
  await expect(page.locator(".admin-notice")).toHaveText("Заявка сохранена");
  await expect(requestsTab).toHaveAccessibleName(tabName(initialCount + 1));
  await page
    .getByRole("combobox", { name: "Статус", exact: true })
    .selectOption("delivery");
  await expect(editor).toContainText("На складе: 8");
  const quantity = page.getByRole("spinbutton", {
    name: "Количество: Browser synthetic tyre",
  });
  await quantity.focus();
  await quantity.hover();
  await page.mouse.wheel(0, 120);
  await expect(quantity).toHaveValue("3");
  const addWidths = await editor.locator(".admin-add").evaluate((node) => {
    const label = node.querySelector("label").getBoundingClientRect().width;
    const button = node.querySelector("button").getBoundingClientRect().width;
    return label / button;
  });
  expect(addWidths).toBeCloseTo(7 / 3, 1);
  await page
    .getByRole("spinbutton", { name: "Количество: Browser synthetic tyre" })
    .fill("9");
  await expect(
    page.getByRole("button", { name: "Сохранить заявку" }),
  ).toBeDisabled();
  await expect(editor).toContainText("недостаточно для отправки");
  await expect(editor.locator(".admin-stock-shortage")).toHaveCSS(
    "color",
    "rgb(180, 35, 24)",
  );
  await page
    .getByRole("spinbutton", { name: "Количество: Browser synthetic tyre" })
    .fill("3");
  await expect(
    page.getByRole("button", { name: "Сохранить заявку" }),
  ).toBeEnabled();
  await page
    .getByLabel("Комментарий сотрудника", { exact: false })
    .fill("Передано курьеру");
  const conflictURL = /\/api\/admin\/requests\/[^/?]+$/;
  const conflict = async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "insufficient_stock",
          message:
            "Заявка не сохранена, статус не изменён. Остатки изменились.",
        },
      }),
    });
  };
  await page.route(conflictURL, conflict);
  const refreshed = page.waitForResponse((response) =>
    response.url().includes("/api/admin/products?offset=0"),
  );
  await page.getByRole("button", { name: "Сохранить заявку" }).click();
  await refreshed;
  await expect(page.getByRole("alert")).toContainText("статус не изменён");
  await expect(requestsTab).toHaveAccessibleName(tabName(initialCount + 1));
  await expect(
    page.getByLabel("Комментарий сотрудника", { exact: false }),
  ).toHaveValue("Передано курьеру");
  await expect(
    page.getByRole("combobox", { name: "Статус", exact: true }),
  ).toHaveValue("delivery");
  await page.unroute(conflictURL, conflict);
  await page.getByRole("button", { name: "Сохранить заявку" }).click();
  await expect(
    page.getByRole("spinbutton", {
      name: "Количество: Browser synthetic tyre",
    }),
  ).toBeDisabled();
  await expect(editor.locator("summary")).toHaveCount(2);
  await expect(requestsTab).toHaveAccessibleName(tabName(initialCount));
  await page.screenshot({
    path: ".tmp/administrator-desktop.png",
    fullPage: true,
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Заявки покупателей" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Каталог и остатки", exact: true })
    .click();
  await expect(row.getByRole("cell").nth(2)).toHaveText("5");
  await page.getByRole("button", { name: "Добавить товар" }).click();
  await page
    .getByLabel("Название", { exact: true })
    .fill("Browser added wheel");
  await page.getByLabel("Цена за штуку, ₽").fill("2500");
  await page.getByLabel("Текущий остаток, шт.").fill("4");
  await page.getByRole("button", { name: "Сохранить товар" }).click();
  await page.getByRole("button", { name: "Шины", exact: true }).click();
  await page
    .locator(".admin-filter-panel")
    .getByLabel("Поиск", { exact: true })
    .fill("Browser added wheel");
  await page
    .locator(".admin-filter-panel")
    .getByRole("button", { name: "Применить", exact: true })
    .click();
  const added = page
    .getByRole("row")
    .filter({ hasText: "Browser added wheel" });
  await added.getByRole("button", { name: "Изменить" }).click();
  await page.getByLabel("Показывать на витрине").uncheck();
  await page.getByRole("button", { name: "Сохранить товар" }).click();
  await expect(added).toHaveCount(0);
  const filters = page.locator(".admin-filter-panel");
  await filters.getByLabel("Показать скрытые товары").check();
  await filters.getByRole("button", { name: "Применить", exact: true }).click();
  await expect(added).toHaveClass(/admin-hidden-product/);
  await expect(added.locator("td").first()).toHaveCSS(
    "background-color",
    "rgb(240, 241, 243)",
  );
  const publicList = await (
    await request.get("/api/products?limit=100")
  ).json();
  expect(publicList.items.some((p) => p.name === "Browser added wheel")).toBe(
    false,
  );
  await page
    .locator(".admin-filter-panel")
    .getByRole("button", { name: "Сбросить фильтры", exact: true })
    .click();
  await page.getByRole("button", { name: "Все товары", exact: true }).click();
  await page.locator(".admin-column-picker summary").click();
  await page.getByRole("checkbox", { name: "Бренд", exact: true }).check();
  await page
    .getByRole("checkbox", { name: "Вылет ET, мм", exact: true })
    .check();
  await expect(
    page.getByRole("columnheader").filter({ hasText: "Вылет ET" }),
  ).toBeVisible();
  const sorted = page.waitForResponse(
    (r) => r.url().includes("sort=unit_price_rub") && r.status() === 200,
  );
  await page
    .getByRole("columnheader")
    .filter({ hasText: "Цена за единицу" })
    .getByRole("button")
    .click();
  await sorted;
  await expect(
    page.getByRole("columnheader").filter({ hasText: "Цена за единицу" }),
  ).toHaveAttribute("aria-sort", "ascending");
  await page.reload();
  await page
    .getByRole("button", { name: "Каталог и остатки", exact: true })
    .click();
  await expect(
    page.getByRole("columnheader").filter({ hasText: "Вылет ET" }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader").filter({ hasText: "Цена за единицу" }),
  ).toHaveAttribute("aria-sort", "ascending");
  const zero = page.locator("tr.admin-zero-stock").first();
  await expect(zero.locator('td[data-column="stock"]')).toHaveText("0");
  await expect(zero.locator("td").first()).toHaveCSS(
    "background-color",
    "rgb(255, 241, 242)",
  );
  await page.getByRole("button", { name: "Шины", exact: true }).click();
  const picker = page.locator(".admin-column-picker");
  if (!(await picker.evaluate((el) => el.open)))
    await picker.locator("summary").click();
  await expect(
    picker.getByRole("checkbox", { name: "Вылет ET, мм", exact: true }),
  ).toHaveCount(0);
  await expect(
    picker.getByRole("checkbox", { name: "Бренд", exact: true }),
  ).not.toBeChecked();
  if (!(await picker.evaluate((el) => el.open)))
    await picker.locator("summary").click();
  await picker
    .getByRole("checkbox", { name: "Ширина шины", exact: true })
    .check();
  await page.getByRole("button", { name: "Диски", exact: true }).click();
  await expect(
    picker.getByRole("checkbox", { name: "Ширина шины", exact: true }),
  ).toHaveCount(0);
  await picker
    .getByRole("checkbox", { name: "Вылет ET, мм", exact: true })
    .check();
  await page.reload();
  await page
    .getByRole("button", { name: "Каталог и остатки", exact: true })
    .click();
  await page.getByRole("button", { name: "Шины", exact: true }).click();
  await expect(
    page.getByRole("columnheader").filter({ hasText: "Ширина шины" }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader").filter({ hasText: "Вылет ET" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Диски", exact: true }).click();
  await expect(
    page.getByRole("columnheader").filter({ hasText: "Вылет ET" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: ".tmp/administrator-mobile.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Материалы", exact: true }).click();
  await page.getByRole("button", { name: "О нас", exact: true }).click();
  await expect(page.getByLabel("Заголовок", { exact: true })).toHaveValue(
    /лет на рынке/,
  );
  await page.getByRole("button", { name: "Контакты", exact: true }).click();
  await expect(page.getByLabel("Заголовок", { exact: true })).toHaveValue(
    "Контакты",
  );
  await page.getByRole("button", { name: "Блог", exact: true }).click();
  await page.getByRole("button", { name: "Новая статья", exact: true }).click();
  await page.getByLabel("Адрес материала").fill("browser-material");
  await page.getByLabel("Заголовок", { exact: true }).fill("Проверка статьи");
  const visual = page.getByRole("textbox", { name: "Описание", exact: true });
  await visual.fill("Пример");
  await page.getByRole("button", { name: "H2", exact: true }).click();
  await page.route("https://images.example.org/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>',
    }),
  );
  await page.getByRole("button", { name: "Изображение", exact: true }).click();
  await page
    .getByLabel("Адрес", { exact: true })
    .fill("https://images.example.org/wheel.webp");
  await page.getByLabel("Описание изображения").fill("Колесо");
  await page.getByRole("button", { name: "Вставить" }).click();
  await expect(visual.getByRole("img", { name: "Колесо" })).toBeVisible();
  await page.getByRole("button", { name: "Исходный HTML" }).click();
  await expect(
    page.getByRole("textbox", { name: "Исходный HTML" }),
  ).toHaveValue(/<h2>Пример<\/h2>/);
  await page
    .getByRole("textbox", { name: "Исходный HTML" })
    .fill(
      '<h2>Пример</h2><blockquote>Совет</blockquote><img src="https://images.example.org/wheel.webp" alt="Колесо">',
    );
  await page.getByRole("button", { name: "Предпросмотр" }).click();
  const preview = page.frameLocator('iframe[title="Предпросмотр на витрине"]');
  await expect(
    preview.getByRole("heading", { name: "Проверка статьи" }),
  ).toBeVisible();
  await expect(preview.locator("blockquote")).toHaveCSS(
    "border-left-width",
    "4px",
  );
  await expect(preview.getByRole("img", { name: "Колесо" })).toHaveAttribute(
    "src",
    "https://images.example.org/wheel.webp",
  );
  await page.getByRole("button", { name: "Сохранить черновик" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Черновик сохранён" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "К статьям" }).click();
  await page.getByRole("button", { name: /Проверка статьи.*Черновик/ }).click();
  await page.getByRole("button", { name: "Опубликовать", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Снимок обновлён" }),
  ).toBeVisible();
  const snap = await (await request.get("/api/products/snapshot")).json();
  expect(
    Date.parse(
      snap.materials.find((m) => m.slug === "browser-material").published_at,
    ),
  ).toBeGreaterThan(0);
  expect(
    snap.materials.find((m) => m.slug === "browser-material").body,
  ).toContain("<h2>Пример</h2>");
  await page.getByRole("button", { name: "К статьям" }).click();
  await page
    .getByRole("button", { name: /Проверка статьи.*Опубликовано/ })
    .click();
  await page.getByLabel("Анонс").fill("Следующая версия");
  await page.getByRole("button", { name: "Сохранить черновик" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Черновик сохранён" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "К статьям" }).click();
  await expect(
    page.getByRole("button", { name: /Проверка статьи.*есть правки/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Вход для сотрудников" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
