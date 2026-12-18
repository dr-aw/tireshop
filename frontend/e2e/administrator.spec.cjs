const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

test("page editor separates legacy content from settings and shows revision history", async ({
  page,
}) => {
  const baseline = { summary: "", version: 1, published: true };
  const materials = {
    about: {
      ...baseline,
      slug: "about",
      title: "О компании",
      body: "<p>Описание компании</p><ul><li>Прямые поставки</li><li>Доставка</li></ul>",
    },
    contacts: {
      ...baseline,
      slug: "contacts",
      title: "Контакты",
      body: "<h2>Адрес</h2><p>Склад 1</p><h2>Телефон</h2><p>+7 900 000-00-01<br>+7 900 000-00-02</p><p>Вход со двора</p>",
    },
  };
  const changedAt = "2026-01-02T09:30:00Z";
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({ json: { username: "browser-admin", role: "admin" } }),
  );
  await page.route("**/api/admin/requests?offset=0", (route) =>
    route.fulfill({ json: { items: [], created_count: 0 } }),
  );
  await page.route("**/api/admin/materials/contacts/history", (route) =>
    route.fulfill({
      json: [
        {
          ...materials.contacts,
          actor: "browser-admin",
          action: "draft",
          created_at: changedAt,
        },
        {
          ...materials.contacts,
          version: 1,
          settings: { ...materials.contacts.settings, address: "Склад 1" },
          actor: "previous-admin",
          action: "publish",
          created_at: "2026-01-01T09:30:00Z",
        },
      ],
    }),
  );
  await page.route("**/api/admin/materials", (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: Object.values(materials) });
    }
    const edit = route.request().postDataJSON();
    const version = edit.version + 1;
    materials[edit.slug] = { ...materials[edit.slug], ...edit, version };
    return route.fulfill({ json: { version } });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/administrator");
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: "Материалы", exact: true }).click();
  const sections = page.getByRole("navigation", { name: "Разделы материалов" });
  const blog = sections.getByRole("button", { name: "Блог", exact: true });
  const about = sections.getByRole("button", { name: "О нас", exact: true });
  await expect(blog).toHaveAttribute("aria-pressed", "true");
  await about.click();
  await expect(about).toHaveAttribute("aria-pressed", "true");
  await expect(about).toHaveCSS("background-color", "rgb(201, 35, 50)");
  await expect(blog).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByLabel("Тег 1", { exact: true })).toHaveValue(
    "Прямые поставки",
  );
  await page
    .getByLabel("Тег 1", { exact: true })
    .fill("Прямые поставки из Японии");
  await page.getByRole("button", { name: "Удалить тег 2" }).click();
  await page.getByRole("button", { name: "Добавить тег" }).click();
  await page.getByLabel("Тег 2", { exact: true }).fill("Доставка по России");
  await page.getByRole("button", { name: "Предпросмотр" }).click();
  const preview = page.frameLocator('iframe[title="Предпросмотр на витрине"]');
  await expect(preview.locator(".benefits li")).toHaveText([
    "Прямые поставки из Японии",
    "Доставка по России",
  ]);
  const save = page.getByRole("button", { name: "Сохранить черновик" });
  await save.click();
  await expect(page.getByText("Черновик сохранён")).toBeVisible();
  expect(materials.about).toMatchObject({
    body: "<p>Описание компании</p>",
    settings: { tags: ["Прямые поставки из Японии", "Доставка по России"] },
  });

  await sections.getByRole("button", { name: "Контакты", exact: true }).click();
  const address = page.getByRole("textbox", { name: "Адрес", exact: true });
  await expect(address).toHaveValue("Склад 1");
  await address.fill("Склад 2\nВорота 3");

  const phone = (index) =>
    page.getByRole("textbox", { name: "Телефон " + index, exact: true });
  await expect(phone(1)).toHaveValue("+7 900 000-00-01");
  await expect(phone(1)).toHaveAccessibleDescription(
    "Отображается в шапке сайта",
  );
  await expect(phone(2)).toHaveValue("+7 900 000-00-02");
  await expect(phone(3)).toHaveCount(0);
  await phone(1).fill("+7 900 000-00-00");
  await page.getByRole("button", { name: "Добавить телефон 3" }).click();
  await phone(3).fill("+7 900 000-00-03");
  await expect(
    page.getByRole("button", { name: /Добавить телефон/ }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  await page
    .getByRole("textbox", { name: "Режим работы", exact: true })
    .fill("Пн–Пт 10:00–18:00");
  await page.getByLabel("Ссылка MAX").fill("https://max.ru/test");
  await page.getByLabel("Ссылка Telegram").fill("https://t.me/test");
  await page.getByLabel("Ссылка WhatsApp").fill("https://wa.me/79000000000");
  await save.click();
  await expect(page.getByText("Черновик сохранён")).toBeVisible();
  expect(materials.contacts).toMatchObject({
    body: "<p>Вход со двора</p>",
    settings: {
      address: "Склад 2\nВорота 3",
      phone: "+7 900 000-00-00\n+7 900 000-00-02\n+7 900 000-00-03",
      hours: "Пн–Пт 10:00–18:00",
      max_url: "https://max.ru/test",
      telegram_url: "https://t.me/test",
      whatsapp_url: "https://wa.me/79000000000",
    },
  });
  await page.getByText("История изменений", { exact: true }).click();
  const latest = page.getByRole("listitem").filter({ hasText: "Версия 2" });
  await expect(latest).toContainText("browser-admin");
  await expect(latest).toContainText("Сохранён черновик");
  await expect(latest).toContainText("Изменения в полях «Адрес»");
  await expect(latest.locator("time")).toHaveAttribute("datetime", changedAt);
  await expect(address).toHaveValue("Склад 2\nВорота 3");
  await expect(phone(3)).toHaveValue("+7 900 000-00-03");
  await page.getByRole("button", { name: "Удалить телефон 3" }).click();
  await expect(phone(3)).toHaveCount(0);
  await phone(1).fill("");
  await save.click();
  await expect(page.getByText("Черновик сохранён")).toBeVisible();
  expect(materials.contacts.settings.phone).toBe("\n+7 900 000-00-02");
  await expect(phone(1)).toHaveValue("");
  await expect(phone(2)).toHaveValue("+7 900 000-00-02");
});

test("requests tab hides the counter when no requests are created", async ({
  page,
}) => {
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({ json: { username: "browser-admin", role: "admin" } }),
  );
  await page.route("**/api/admin/requests?offset=0", (route) =>
    route.fulfill({ json: { items: [], created_count: 0 } }),
  );
  const loaded = page.waitForResponse("**/api/admin/requests?offset=0");
  await page.goto("/administrator");
  await loaded;
  await expect(page.getByRole("button", { name: /^Продажи/ })).toBeEnabled();
  await expect(
    page.getByRole("button", { name: /^Продажи/ }),
  ).toHaveAccessibleName("Продажи");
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
  await expect(page.getByRole("heading", { name: "Продажи" })).toBeVisible();
  const dialog = page.getByRole("dialog");
  const action = (name) =>
    dialog.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  const services = dialog.getByRole("list", { name: "Доступность сервисов" });
  await expect(services.getByRole("img", { name: "Доступен" })).toHaveCount(3);
  await expect(services.getByText(/^\d+ мс$/)).toHaveCount(3);
  await action("Активные сеансы");
  await expect(dialog.getByText("Текущий сеанс")).toBeVisible();
  await action("Назад");
  await action("Управление ролями и пользователями");
  const table = dialog.getByRole("table", { name: "Пользователи и роли" });
  const adminRow = table.getByRole("row").filter({ hasText: "browser-admin" });
  await expect(adminRow).toContainText("Администратор");
  await expect(adminRow.getByRole("button")).toHaveCount(0);
  await action("Добавить пользователя");
  await dialog.getByLabel("Логин").fill("test-worker");
  await action("Сгенерировать");
  await action("Создать");
  const worker = dialog.getByRole("row").filter({ hasText: "test-worker" });
  await expect(worker).toContainText("Наблюдатель");
  await worker.getByText("Изменить").click();
  await dialog.getByRole("combobox", { name: "Роль" }).selectOption("operator");
  await dialog.getByRole("checkbox").check();
  await action("Сгенерировать");
  await action("Сохранить");
  await expect(worker).toContainText("Оператор");
  await worker.getByText("Изменить").click();
  await action("Отключить пользователя");
  await action("Подтвердить отключение");
  await expect(worker).toContainText("browser-admin");
  await action("Добавить пользователя");
  await dialog.getByLabel("Логин").fill("test-worker");
  await expect(dialog.getByRole("status")).toContainText("уже использовался");
  await action("Сгенерировать");
  await action("Восстановить");
  await expect(dialog.getByText(/снова активна/)).toBeVisible();
  await action("Закрыть настройки");
  const requestsTab = page.getByRole("button", { name: /^Продажи(?: |$)/ });
  const initialList = await page.request.get("/api/admin/requests");
  expect(initialList.ok()).toBe(true);
  const { created_count: initialCount } = await initialList.json();
  const tabName = (count) => (count > 0 ? `Продажи (${count})` : "Продажи");
  await expect(requestsTab).toHaveAccessibleName(tabName(initialCount));
  await page
    .getByRole("button", { name: "Каталог и остатки", exact: true })
    .click();
  const row = page
    .getByRole("row")
    .filter({ hasText: "Browser synthetic tyre" });
  await row.getByRole("button", { name: "Изменить" }).click();
  await page.getByLabel("Текущий остаток, шт.").fill("11");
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
  await expect(editor).toContainText("На складе: 11");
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
    .fill("12");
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
  await expect(page.getByRole("heading", { name: "Продажи" })).toBeVisible();
  await page
    .getByRole("button", { name: "Каталог и остатки", exact: true })
    .click();
  await expect(row.getByRole("cell").nth(2)).toHaveText("8");
  await row.getByRole("button", { name: "Продать", exact: true }).click();
  await dialog.getByLabel("Количество").fill("9");
  await expect(dialog.getByText("Недостаточно товара")).toHaveCSS(
    "color",
    "rgb(180, 35, 24)",
  );
  await expect(dialog.getByText("Продать и списать")).toBeDisabled();
  await dialog.getByLabel("Количество").fill("2");
  await dialog.getByLabel("Цена за ед.").fill("17000");
  const channel = dialog.getByLabel("Канал продажи");
  await expect(channel.locator("option")).toHaveText([
    "Свободная продажа (с/п)",
    "Дром",
    "Авито",
    "Другое",
  ]);
  await channel.selectOption("avito");
  await action("Продать и списать");
  await expect(row.getByRole("cell").nth(2)).toHaveText("6");
  await requestsTab.click();
  await page.getByRole("button", { name: "Авито", exact: true }).click();
  const saleRow = page
    .getByRole("row")
    .filter({ hasText: "Авито" })
    .filter({ hasText: "browser-admin" });
  await expect(saleRow).toContainText("Продано");
  await expect(saleRow).toContainText(/34\s000/);
  await expect(page.locator(".sales-day").first()).toContainText(
    /Продано позиций 2 на сумму 34\s000 руб/,
  );
  await page.getByRole("button", { name: "Новая продажа" }).click();
  await dialog.getByLabel("Поиск товара").fill("  browS  ");
  await expect(dialog.locator(".sale-results strong mark").first()).toHaveText(
    "Brows",
  );
  await dialog.getByLabel("Поиск товара").fill("Browser synthetic tyre");
  await dialog.getByRole("button", { name: /Browser synthetic tyre/ }).click();
  await expect(dialog.getByLabel("Цена за ед.")).toHaveValue("18000");
  await action("Продать и списать");
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "Свободная продажа (с/п)" })
      .first(),
  ).toContainText("Продано");
  await page
    .getByRole("button", { name: "Каталог и остатки", exact: true })
    .click();
  await expect(row.getByRole("cell").nth(2)).toHaveText("5");
  await test.step("Record and reverse an expense", () => checkFinance(page));
  await test.step("Record a text sale from finance", () => checkTextSale(page));
  await page
    .getByRole("button", { name: "Каталог и остатки", exact: true })
    .click();
  await page.getByRole("button", { name: "Добавить товар" }).click();
  await page
    .getByLabel("Название", { exact: true })
    .fill("Browser added wheel");
  await page.getByLabel("Цена за штуку, ₽").fill("2500");
  await page.getByLabel("Текущий остаток, шт.").fill("4");
  await page.getByRole("button", { name: "Сохранить товар" }).click();
  await page.getByRole("button", { name: "Шины", exact: true }).click();
  await page.locator(".admin-filter-panel summary").click();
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
  await filters.locator("summary").click();
  await filters.getByLabel("Видимость").selectOption("");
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
  await page.getByRole("button", { name: "Архив", exact: true }).click();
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
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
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
  const blogTag = page.getByRole("checkbox", { name: "Блог", exact: true });
  const newsTag = page.getByRole("checkbox", { name: "Новость", exact: true });
  await expect(blogTag).toBeChecked();
  await blogTag.uncheck();
  await newsTag.check();
  await page.getByRole("button", { name: "Добавить тег" }).click();
  await page.locator(".material-tag input").fill("Обзор");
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
  await page.getByRole("button", { name: "Вставить", exact: true }).click();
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
  await expect(preview.locator(".blog-tags > span")).toHaveText([
    "Новость",
    "Обзор",
  ]);
  await expect(preview.locator("blockquote")).toHaveCSS(
    "border-left-width",
    "4px",
  );
  await expect(preview.getByRole("img", { name: "Колесо" })).toHaveAttribute(
    "src",
    "https://images.example.org/wheel.webp",
  );
  await page.getByRole("button", { name: "Исходный HTML" }).click();
  await visual.press("Control+End");
  await page.getByRole("button", { name: "Вставить таблицу" }).click();
  await page.keyboard.insertText("Размер шины");
  await expect(preview.locator("th").first()).toHaveText("Размер шины");
  await page.getByRole("button", { name: "Сохранить черновик" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Черновик сохранён" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "К статьям" }).click();
  await page.getByRole("button", { name: /Проверка статьи.*Черновик/ }).click();
  await expect(newsTag).toBeChecked();
  await expect(blogTag).not.toBeChecked();
  await expect(page.locator(".material-tag input")).toHaveValue("Обзор");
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
  expect(
    snap.materials.find((m) => m.slug === "browser-material").body,
  ).toContain("<th><p>Размер шины</p></th>");
  expect(
    snap.materials.find((m) => m.slug === "browser-material").settings.tags,
  ).toEqual(["Новость", "Обзор"]);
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
  await checkPublishedPageSettings(page);
  await page.goto("/administrator");
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Вход для сотрудников" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

async function checkPublishedPageSettings(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: "Материалы", exact: true }).click();
  const tabs = page.getByRole("navigation", { name: "Разделы материалов" });
  await tabs.getByRole("button", { name: "О нас", exact: true }).click();
  await page.getByLabel("Тег 1", { exact: true }).fill("Проверка тега");
  const publish = page.getByRole("button", {
    name: "Опубликовать",
    exact: true,
  });
  await publish.click();
  await expect(page.getByText(/Снимок обновлён/)).toBeVisible();
  await tabs.getByRole("button", { name: "Контакты", exact: true }).click();
  await page.getByLabel("Телефон 1", { exact: true }).fill("+7 900 111-22-33");
  await page.getByLabel("Ссылка Telegram").fill("https://t.me/test_store");
  await publish.click();
  await expect(page.getByText(/Снимок обновлён/)).toBeVisible();
  await tabs.getByRole("button", { name: "О нас", exact: true }).click();
  await expect(page.getByLabel("Тег 1", { exact: true })).toHaveValue(
    "Проверка тега",
  );
  await page.getByLabel("Тег 1", { exact: true }).fill("Обновлённый тег");
  await publish.click();
  await expect(page.getByText(/Снимок обновлён/)).toBeVisible();
  await page.locator(".material-history summary").click();
  await expect(page.locator(".material-history li").first()).toContainText(
    "browser-admin",
  );
  await page.goto("/about/");
  await expect(page.locator(".benefits li").first()).toHaveText(
    "Обновлённый тег",
  );
  await page.route("https://api-maps.yandex.ru/**", (route) => route.abort());
  await page.goto("/contacts/");
  await expect(
    page.getByRole("link", { name: "Написать в Telegram" }),
  ).toHaveAttribute("href", "https://t.me/test_store");
  await expect(page.locator(".contact-card")).toHaveCount(3);
  await expect(page.locator(".shop-phone")).toHaveAttribute(
    "href",
    "tel:+79001112233",
  );
  await page.goto("/");
  await expect(page.locator(".shop-phone")).toHaveText("+7 900 111-22-33");
}

async function checkFinance(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Финансы").click();
  await button("Сегодня").click();
  await expect(button("XLSX")).toBeDisabled();
  await button("Добавить расход").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Сумма, руб.").fill("13500");
  await dialog.getByLabel("Категория").selectOption("fees");
  await dialog.getByLabel("Комментарий").fill("Синтетическая комиссия");
  await button("Записать расход").click();
  await expect(page.locator(".fin-metrics .fin-red").first()).toContainText(
    "13 500 руб.",
  );
  await page
    .locator(".fin-breakdown.out button")
    .filter({ hasText: "Комиссии площадок" })
    .click();
  await expect(page.locator(".fin-list")).toContainText(
    "Синтетическая комиссия",
  );
  await button("Отменить расход").click();
  await dialog.getByLabel("Причина отмены").fill("Повторный ввод");
  await button("Подтвердить отмену").click();
  await expect(page.locator(".fin-list")).toContainText(
    "Расходов по выбранным условиям нет",
  );
  await button("Фильтры").click();
  await dialog.getByLabel("Статус расхода").selectOption("cancelled");
  await button("Применить фильтры").click();
  await expect(page.locator(".fin-list")).toContainText("Повторный ввод");
  await button("Обзор").click();
  await expect(page.locator(".fin-metrics .fin-red").first()).toHaveText(
    "0 руб.",
  );
}

async function checkTextSale(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 740 });
  await button("Добавить доход").click();
  const dialog = page.getByRole("dialog");
  const sell = button("Продать без списания");
  await expect(sell).toBeDisabled();
  await expect(dialog.getByLabel("Канал продажи")).toHaveValue("direct");
  await dialog.getByLabel("Канал продажи").selectOption("drom");
  await dialog.getByLabel("Описание продажи").fill("Синтетическая услуга");
  await dialog.getByLabel("Количество").fill("2");
  await dialog.getByLabel("Цена за ед.").fill("352");
  await dialog.getByLabel("Дата продажи").fill("2003-02-01");
  await button("Из каталога").click();
  await dialog.getByLabel("Поиск товара").fill("Browser synthetic tyre");
  await dialog.getByRole("button", { name: /Browser synthetic tyre/ }).click();
  await expect(button("Продать и списать")).toBeEnabled();
  await button("Без списания").click();
  await expect(dialog.locator(".sale-total")).toContainText("704 руб.");
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(
    true,
  );
  const posted = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/api/admin/requests"),
  );
  await sell.click();
  const body = (await posted).postDataJSON();
  expect(body.items).toBeUndefined();
  expect(body.text_item).toEqual({
    name: "Синтетическая услуга",
    quantity: 2,
    unit_price_rub: 352,
    day: "2003-02-01",
  });
  await expect(page.locator(".fin-metrics button .fin-green")).toHaveText(
    "704 руб.",
  );
  await expect(page.locator(".fin-stats")).toContainText("Сделок 1");
  await page.locator(".fin-metrics button").first().click();
  await button("Открыть").click();
  const editor = page.locator(".admin-editor");
  await expect(editor).toContainText("Синтетическая услуга");
  await expect(editor).toContainText("01.02.2003");
  await expect(editor).toContainText("Без списания");
  await expect(editor.locator("a[href^='/products/']")).toHaveCount(0);
  await expect(editor).not.toContainText("На складе");
  await page.setViewportSize(viewport);
}

test("sale picker marks literal matches in names, SKU and sizes", async ({
  page,
}) => {
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({ json: { username: "staff", role: "operator" } }),
  );
  await page.route("**/api/admin/requests?*", (route) =>
    route.fulfill({ json: { items: [], created_count: 0 } }),
  );
  await page.route("**/api/admin/products?*", (route) =>
    route.fulfill({
      json: {
        total: 1,
        items: [
          {
            id: "test",
            name: "205/85R16 Michelin XDW",
            unit_price_rub: 4500,
            stock: 5,
            details: { sku: "MICH.[01]", size: "22.5" },
          },
        ],
      },
    }),
  );
  await page.goto("/administrator");
  await page.getByRole("button", { name: "Новая продажа" }).click();
  const input = page.getByLabel("Поиск товара");
  const marks = page.locator(".sale-results mark");
  await input.fill("mich");
  await expect(marks).toHaveText(["Mich", "MICH"]);
  await input.fill(".[");
  await expect(marks).toHaveText([".["]);
  await input.fill("22.5");
  await expect(marks).toHaveText(["22.5"]);
  await input.fill("");
  await expect(marks).toHaveCount(0);
});
