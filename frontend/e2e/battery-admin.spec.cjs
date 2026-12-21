const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

const capacityLabel = "Ёмкость, А·ч";
const currentLabel = "Пусковой ток, А";
const productName = "Тестовый аккумулятор";

async function openCatalog(page, initialItems = []) {
  const items = new Map(initialItems.map((product) => [product.id, product]));
  const writes = [];
  await page.route("**/api/admin/**", async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const method = request.method();
    if (pathname === "/api/admin/session")
      return route.fulfill({ json: { username: "tester", role: "admin" } });
    if (pathname === "/api/admin/requests")
      return route.fulfill({ json: { items: [], created_count: 0 } });
    if (pathname === "/api/admin/products/filters")
      return route.fulfill({ json: { options: {} } });
    if (pathname === "/api/admin/products" && method === "GET") {
      const kind = searchParams.get("kind");
      const matching = [...items.values()].filter(
        (product) => !kind || product.details.kind === kind,
      );
      return route.fulfill({
        json: { items: matching, total: matching.length },
      });
    }
    if (
      (method === "POST" && pathname === "/api/admin/products") ||
      (method === "PUT" && pathname.startsWith("/api/admin/products/"))
    ) {
      const product = request.postDataJSON();
      const saved = { ...product, version: product.version + 1 };
      writes.push({ method, pathname, product });
      items.set(saved.id, saved);
      return route.fulfill({
        status: method === "POST" ? 201 : 200,
        json: saved,
      });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto("/administrator");
  await button(page, "Каталог и остатки").click();
  return writes;
}

const button = (root, name) => root.getByRole("button", { name, exact: true });
const field = (root, name) => root.getByLabel(name, { exact: true });
const row = (page, name) =>
  page.locator(".admin-products-table tbody tr").filter({ hasText: name });

test("creates and edits a battery on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 820 });
  const writes = await openCatalog(page);
  await button(page, "АКБ").click();
  await button(page, "Добавить товар").click();

  const editor = page.locator(".admin-editor");
  const category = field(editor, "Категория");
  const saleUnit = field(editor, "Штук в единице продажи");
  const capacity = field(editor, capacityLabel);
  const current = field(editor, currentLabel);
  const save = button(editor, "Сохранить товар");
  await expect(category).toHaveValue("battery");
  await expect(field(editor, "Состояние")).toHaveValue("Новый");
  await expect(saleUnit).toHaveValue("1");
  await expect(saleUnit).toBeDisabled();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);

  await category.selectOption("tyre");
  await field(editor, "Размер шины").fill("205/85R16");
  await field(editor, "Сезонность").fill("Летняя");
  await saleUnit.fill("4");
  await category.selectOption("wheel");
  await expect(field(editor, "Маркировка диска")).toHaveValue("");
  await field(editor, "Сверловка PCD").fill("10x335");
  await category.selectOption("battery");
  await expect(field(editor, "Сезонность")).toHaveCount(0);
  await expect(field(editor, "Сверловка PCD")).toHaveCount(0);
  await expect(saleUnit).toHaveValue("1");
  await expect(saleUnit).toBeDisabled();

  await field(editor, "Название").fill(productName);
  await field(editor, "Текущий остаток, шт.").fill("2");
  await field(editor, "Бренд").fill("Test Brand");
  await field(editor, "Модель").fill("Test Model");
  await field(editor, "Полярность").selectOption("Обратная");
  await field(editor, "Типоразмер").fill("D31");
  await field(editor, "Тип АКБ").fill("AGM");
  await field(editor, "Страна производства").fill("Россия");
  await capacity.fill("0");
  await current.fill("10001");
  expect(
    await capacity.evaluate((input) => input.validity.rangeUnderflow),
  ).toBe(true);
  expect(await current.evaluate((input) => input.validity.rangeOverflow)).toBe(
    true,
  );
  await current.fill("950");
  await capacity.fill("190.5");
  expect(await capacity.evaluate((input) => input.validity.stepMismatch)).toBe(
    true,
  );
  await save.click();
  expect(writes).toHaveLength(0);
  await capacity.fill("190");
  await save.click();
  await expect(page.getByText("Товар сохранён", { exact: true })).toBeVisible();
  expect(writes[0]).toMatchObject({
    method: "POST",
    product: {
      details: {
        kind: "battery",
        brand: "Test Brand",
        model: "Test Model",
        condition: "Новый",
        units_per_sale: 1,
        capacity_ah: 190,
        starting_current_a: 950,
        polarity: "Обратная",
        case_size: "D31",
        battery_type: "AGM",
        country: "Россия",
        size: "",
        season: "",
        pcd: "",
      },
    },
  });

  await button(row(page, productName), "Изменить").click();
  await expect(category).toHaveValue("battery");
  await expect(capacity).toHaveValue("190");
  await expect(current).toHaveValue("950");
  await expect(field(editor, "Полярность")).toHaveValue("Обратная");
  await expect(field(editor, "Типоразмер")).toHaveValue("D31");
  await expect(field(editor, "Тип АКБ")).toHaveValue("AGM");
  await expect(field(editor, "Страна производства")).toHaveValue("Россия");
  await capacity.fill("225");
  await current.fill("");
  await field(editor, "Полярность").selectOption("");
  await save.click();
  await expect(page.getByText("Товар сохранён", { exact: true })).toBeVisible();
  expect(writes[1]).toMatchObject({
    method: "PUT",
    pathname: `/api/admin/products/${writes[0].product.id}`,
    product: {
      version: 1,
      details: { capacity_ah: 225, starting_current_a: null, polarity: "" },
    },
  });
});

test("keeps battery columns and category fields separate", async ({ page }) => {
  const fixtures = [
    ["bundle", "Комплект шин", { kind: "tyre", units_per_sale: 2 }],
    [
      "wheel",
      "Тестовый диск",
      { kind: "wheel", units_per_sale: 1, pcd: "10x335" },
    ],
    [
      "battery",
      productName,
      {
        kind: "battery",
        units_per_sale: 1,
        capacity_ah: 190,
        polarity: "Прямая",
        brand: "Test Brand",
        condition: "Новый",
      },
    ],
  ].map(([id, name, details]) => ({
    id,
    name,
    available: true,
    version: 1,
    unit_price_rub: 100,
    stock: 2,
    details,
  }));
  const writes = await openCatalog(page, fixtures);
  const picker = page.locator(".admin-column-picker");
  const battery = button(page, "АКБ");
  await battery.click();
  await expect(battery).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, "Тестовый диск")).toHaveCount(0);
  await picker.locator("summary").click();
  await field(picker, capacityLabel).check();
  await field(picker, "Категория").check();
  await expect(field(picker, "Сверловка PCD")).toHaveCount(0);
  await expect(field(picker, "Сезонность")).toHaveCount(0);
  await expect(
    row(page, productName).locator('[data-column="capacity_ah"]'),
  ).toHaveText("190");
  await expect(
    row(page, productName).locator('[data-column="kind"]'),
  ).toHaveText("Аккумулятор");
  const sort = page.waitForRequest((request) => {
    const params = new URL(request.url()).searchParams;
    return (
      params.get("kind") === "battery" && params.get("sort") === "capacity_ah"
    );
  });
  await button(page.locator(".admin-products-table"), capacityLabel).click();
  await sort;

  await button(page, "Шины").click();
  await expect(field(picker, capacityLabel)).toHaveCount(0);
  await expect(field(picker, "Сезонность")).toBeVisible();
  await button(row(page, "Комплект шин"), "Изменить").click();
  const editor = page.locator(".admin-editor");
  const category = field(editor, "Категория");
  await expect(category.locator('option[value="battery"]')).toHaveJSProperty(
    "disabled",
    true,
  );
  await button(editor, "Закрыть").click();

  await button(page, "Диски").click();
  await expect(row(page, "Тестовый диск")).toBeVisible();
  await expect(row(page, productName)).toHaveCount(0);
  await page.reload();
  await button(page, "Каталог и остатки").click();
  await battery.click();
  await expect(
    row(page, productName).locator('[data-column="capacity_ah"]'),
  ).toHaveText("190");
  await expect(
    page.getByRole("columnheader", { name: capacityLabel }),
  ).toHaveAttribute("aria-sort", "ascending");
  await button(row(page, productName), "Изменить").click();
  await category.selectOption("wheel");
  await expect(field(editor, capacityLabel)).toHaveCount(0);
  await expect(field(editor, "Бренд")).toHaveValue("Test Brand");
  await expect(field(editor, "Состояние")).toHaveValue("Новый");
  await field(editor, "Сверловка PCD").fill("10x335");
  await button(editor, "Сохранить товар").click();
  await expect(row(page, productName)).toHaveCount(0);
  expect(writes[0].product.details).toMatchObject({
    kind: "wheel",
    capacity_ah: null,
    starting_current_a: null,
    polarity: "",
    case_size: "",
    battery_type: "",
    country: "",
    pcd: "10x335",
    units_per_sale: 1,
  });
});
