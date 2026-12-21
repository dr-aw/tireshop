const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

const battery = {
  id: "10000000-0000-4000-8000-000000000003",
  name: "Volt Дорожный 95",
  available: true,
  stock: 4,
  unit_label: "шт.",
  unit_price_rub: 12500,
  images: [],
  details: {
    kind: "battery",
    sku: "TEST-BATTERY",
    brand: "Volt & Co",
    capacity_ah: 95,
    polarity: "Обратная",
    case_size: "L5 / B13",
  },
};
const otherBattery = {
  ...battery,
  id: "10000000-0000-4000-8000-000000000006",
  name: "Искра 60",
  unit_price_rub: 8400,
  details: {
    ...battery.details,
    brand: "Искра",
    capacity_ah: 60,
    polarity: "Прямая",
    case_size: "L2",
  },
};
const tyre = {
  ...battery,
  id: "10000000-0000-4000-8000-000000000001",
  name: "Шина 22.5",
  details: { kind: "tyre", rim_diameter: 22.5 },
};
const exactFields = ["brand", "capacity_ah"];

async function mockCatalog(page) {
  const selectionKinds = [];
  const queries = [];
  await page.route("**/api/products/snapshot", (route) =>
    route.fulfill({ json: { materials: [] } }),
  );
  await page.route("**/api/products?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    const min = Number(params.get("price_min") ?? 0);
    const max = Number(params.get("price_max") ?? Infinity);
    const items = [battery, otherBattery, tyre].filter(
      ({ details, unit_price_rub }) =>
        (!params.has("kind") || details.kind === params.get("kind")) &&
        exactFields.every(
          (key) => !params.has(key) || String(details[key]) === params.get(key),
        ) &&
        unit_price_rub >= min &&
        unit_price_rub <= max,
    );
    return route.fulfill({ json: { items, total: items.length } });
  });
  await page.route("**/api/products/filters?kind=battery", (route) =>
    route.fulfill({
      json: {
        options: Object.fromEntries(
          exactFields.map((key) => [
            key,
            [battery, otherBattery].map((p) => String(p.details[key])),
          ]),
        ),
      },
    }),
  );
  await page.route("**/api/products/selection?**", (route) => {
    selectionKinds.push(
      new URL(route.request().url()).searchParams.get("kind"),
    );
    return route.fulfill({ json: { diameters: [], sizes: [] } });
  });
  await page.route(`**/api/products/${battery.id}`, (route) =>
    route.fulfill({ json: battery }),
  );
  return { queries, selectionKinds };
}

for (const width of [320, 1280]) {
  test(`battery filters are open and keep their exact values at ${width}px`, async ({
    page,
  }) => {
    const { queries, selectionKinds } = await mockCatalog(page);
    await page.setViewportSize({ width, height: 850 });
    await page.goto(
      "/catalog/batteries/?diameter=22.5&tyre_size=385%2F65R22.5&width=7.5&capacity_ah=95",
    );

    const panel = page.locator(".catalog-filter-panel");
    const capacity = panel.getByLabel("Ёмкость, А·ч");
    const cards = page.locator(".product");
    await expect(panel).toHaveAttribute("open", "");
    await expect(page.getByRole("searchbox")).toHaveAttribute(
      "placeholder",
      "Модель или артикул",
    );
    await expect(capacity).toBeEnabled();
    await expect(capacity).toHaveValue("95");
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText(battery.name);
    await expect(page).toHaveURL(/\/catalog\/batteries\/\?capacity_ah=95$/);
    await expect(
      page.getByRole("region", { name: "Подбор по размеру" }),
    ).toHaveCount(0);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex,follow",
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);

    await panel.getByLabel("Производитель").selectOption("Volt & Co");
    await expect(panel.getByRole("combobox")).toHaveCount(2);
    await expect(panel.getByLabel("Полярность")).toHaveCount(0);
    await expect(panel.getByLabel("Типоразмер")).toHaveCount(0);
    await panel.getByLabel("Цена, ₽: до").fill("13000");
    await panel.getByRole("button", { name: "Применить", exact: true }).click();
    const expected = {
      brand: "Volt & Co",
      capacity_ah: "95",
      kind: "battery",
      price_max: "13000",
    };
    await expect
      .poll(() => Object.fromEntries(queries.at(-1) ?? []))
      .toMatchObject(expected);
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(
      expected,
    );
    await expect(
      page.getByRole("list", { name: "Активные фильтры" }).getByRole("button"),
    ).toHaveCount(3);
    await page
      .getByRole("button", { name: "Снять фильтр «Ёмкость, А·ч: 95»" })
      .click();
    await expect(capacity).toHaveValue("");
    await expect(page).not.toHaveURL(/capacity_ah=/);
    await expect(page).toHaveURL(/price_max=13000/);

    const categories = page.getByRole("complementary", {
      name: "Категории каталога",
    });
    await categories.getByRole("link", { name: "Шины", exact: true }).click();
    await expect.poll(() => queries.at(-1)?.get("kind")).toBe("tyre");
    await expect(page).not.toHaveURL(
      /brand=|capacity_ah=|polarity=|case_size=/,
    );
    await expect(page).toHaveURL(/price_max=13000/);
    await page.goBack();
    await expect(panel.getByLabel("Производитель")).toHaveValue("Volt & Co");
    await page.reload();
    await expect(panel.getByLabel("Производитель")).toHaveValue("Volt & Co");
    await panel.getByRole("button", { name: "Сбросить фильтры" }).click();
    await expect(page).toHaveURL(/\?kind=battery#catalog$/);
    await expect(cards).toHaveCount(2);
    await expect(
      page.getByRole("list", { name: "Активные фильтры" }),
    ).toHaveCount(0);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    expect(selectionKinds).not.toContain("battery");
  });
}

test("battery cards, product pages and persisted basket use a battery illustration", async ({
  page,
}) => {
  await mockCatalog(page);
  await page.goto("/");
  const categories = page.getByRole("complementary", {
    name: "Категории каталога",
  });
  await expect(categories.locator(".category-link")).toHaveText([
    "Все товары",
    "Шины",
    "Диски",
    "АКБ",
  ]);
  const batteries = categories.getByRole("link", { name: "АКБ", exact: true });
  await expect(batteries).toHaveAttribute("href", "/catalog/batteries/");
  await expect(batteries.locator('svg[aria-hidden="true"]')).toHaveCount(1);
  await batteries.click();
  await expect(batteries).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Автомобильные аккумуляторы в Иркутске",
  );
  const card = page.locator(".product").filter({ hasText: battery.name });
  await expect(card.locator(".category")).toContainText("Аккумулятор");
  await expect(card.locator(".product-image .battery-art")).toHaveCount(1);
  await expect(card.locator(".wheel-art")).toHaveCount(0);
  await card.getByRole("button", { name: "В корзину" }).click();
  await card.getByRole("link", { name: battery.name, exact: true }).click();
  await expect(page.locator(".product-page-gallery .battery-art")).toHaveCount(
    1,
  );
  const specs = page.getByRole("table", { name: "Характеристики товара" });
  await expect(specs).toContainText("Обратная");
  await expect(specs).toContainText("L5 / B13");
  await expect(specs.getByRole("link", { name: "95" })).toHaveAttribute(
    "href",
    "/?kind=battery&capacity_ah=95",
  );
  await page.goto("/cart/");
  const basket = page.locator(".basket");
  await expect(basket).toContainText(battery.name);
  await expect(basket.locator(".basket-image .battery-art")).toHaveCount(1);
  await expect(basket.locator(".wheel-art")).toHaveCount(0);
});
