const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

const product = {
  id: "10000000-0000-4000-8000-000000000002",
  name: "Диск 6.75 × 17.5",
  available: true,
  stock: 5,
  unit_label: "шт.",
  unit_price_rub: 10000,
  images: [],
  details: { kind: "wheel", sku: "TEST-1" },
};

test("search hides stale offers and keeps its result and quantity in both layouts", async ({
  page,
}) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/api/products?**", async (route) => {
    const q = new URL(route.request().url()).searchParams.get("q");
    if (q) await gate;
    const items = q
      ? [product]
      : [
          product,
          {
            ...product,
            id: "10000000-0000-4000-8000-000000000003",
            name: "Шина",
          },
        ];
    await route.fulfill({ json: { items, total: items.length } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator(".product")).toHaveCount(2);
  const input = page.getByRole("searchbox", { name: "Поиск по каталогу" });
  await input.fill("17.5");
  await input.press("Enter");
  await expect(page.locator("#catalog-results")).toBeFocused();
  await expect(page.getByText("Загружаем каталог…")).toBeVisible();
  await expect(page.locator(".product")).toHaveCount(0);
  release();
  await expect(page.locator(".product")).toHaveCount(1);
  await expect(page.locator(".results-heading")).toContainText("1");
  const quantity = page.locator(".product").getByRole("spinbutton");
  await quantity.fill("3");
  for (const [width, colorScheme] of [
    [320, "dark"],
    [390, "light"],
    [768, "light"],
    [1280, "dark"],
    [1440, "light"],
  ]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 860 });
    for (const name of ["Список", "Плитка"]) {
      const button = page.getByRole("button", { name, exact: true });
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await expect(quantity).toHaveValue("3");
      await expect(page).toHaveURL(/q=17.5/);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(
        await page
          .locator(".purchase-row")
          .evaluate((row) => row.scrollWidth <= row.clientWidth + 1),
      ).toBe(true);
    }
  }
  await page.goBack();
  await expect(page.locator(".product")).toHaveCount(2);
});

test("cart and product page share the remaining stock after a previous receipt", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/products?**", (r) =>
    r.fulfill({ json: { items: [product], total: 1 } }),
  );
  await page.route("**/api/products/" + product.id, (r) =>
    r.fulfill({ json: product }),
  );
  await page.goto("/");
  await page.evaluate(() =>
    sessionStorage.setItem(
      "tireshop.checkout.v1",
      JSON.stringify({ receipt: "previous" }),
    ),
  );
  await page.reload();
  await expect(page.locator(".receipt")).toBeVisible();
  const card = page.locator(".product").filter({ hasText: product.name });
  await card.getByRole("spinbutton").fill("3");
  await card.locator(".add-button").click();
  await expect(card.getByRole("spinbutton")).toHaveAttribute("max", "2");
  await card.locator("h3 a").click();
  const detail = page.locator(".product-page");
  await expect(detail.getByText(/Можно добавить ещё: 2/)).toBeVisible();
  await expect(detail.getByRole("spinbutton")).toHaveAttribute("max", "2");
  await detail.getByRole("spinbutton").fill("2");
  await detail.locator(".add-button").click();
  await expect(detail.locator(".add-button")).toBeDisabled();
  await page.locator(".cart-feedback a").click();
  await expect(page).toHaveURL(/\/cart\/$/);
  await expect(page.locator(".receipt")).toHaveCount(0);
  await expect(page.locator(".basket").getByRole("spinbutton")).toHaveValue(
    "5",
  );
  await expect(
    page.getByRole("button", { name: "Оформить заявку" }),
  ).toBeEnabled();
});

test("stock check can be retried and corrected without losing buyer details", async ({
  page,
}) => {
  let stock = 3,
    offline = false,
    posts = 0;
  await page.route("**/api/products/" + product.id, (r) =>
    offline ? r.abort() : r.fulfill({ json: { ...product, stock } }),
  );
  await page.route("**/api/requests", (r) => {
    posts++;
    return r.fulfill({ status: 201, json: { request_id: "test" } });
  });
  await page.goto("/products/" + product.id);
  await page.locator(".product-page").getByRole("spinbutton").fill("3");
  await page.locator(".product-page .add-button").click();
  const submit = page.getByRole("button", { name: "Оформить заявку" });
  await expect(submit).toBeEnabled();
  await page.getByLabel("Имя", { exact: true }).fill("Тест");
  await page.getByLabel("Телефон", { exact: true }).fill("+79000000000");
  offline = true;
  await submit.click();
  await expect(submit).toBeDisabled();
  offline = false;
  stock = 1;
  await page
    .getByRole("button", { name: "Проверить наличие", exact: true })
    .click();
  await expect(page.getByText("Уменьшите количество")).toBeVisible();
  await expect(submit).toBeDisabled();
  expect(posts).toBe(0);
  await page.locator(".basket").getByRole("spinbutton").fill("1");
  await expect(page.getByLabel("Имя", { exact: true })).toHaveValue("Тест");
  await submit.click();
  await expect(page.locator(".receipt")).toBeFocused();
  expect(posts).toBe(1);
});

test("checkout stays on the page when the browser cannot persist a basket", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "tireshop.cart.v1") throw new Error("Storage unavailable");
      return setItem.call(this, key, value);
    };
  });
  await page.route("**/api/products/" + product.id, (r) =>
    r.fulfill({ json: product }),
  );
  await page.goto("/products/" + product.id);
  await page.locator(".product-page .add-button").click();
  await expect(page.locator(".cart-link")).toHaveAttribute("href", "#checkout");
  await page.locator(".cart-feedback a").click();
  await expect(page).toHaveURL(/#checkout$/);
  await expect(page.locator(".basket")).toContainText(product.name);
  await expect(
    page.getByText(/Корзина доступна только на этой странице/),
  ).toBeVisible();
});

test("original illustrations and compact specifications follow the product data", async ({
  page,
}) => {
  const wheel = {
    ...product,
    details: {
      ...product.details,
      pcd: "10×335",
      wheel_offset: 0,
      location: "private",
      description: " ",
    },
  };
  const tyre = {
    ...product,
    id: "10000000-0000-4000-8000-000000000003",
    name: "Шина",
    details: {
      kind: "tyre",
      season: "Зимняя",
      tread_percent: 80,
      production_year: 2023,
    },
  };
  await page.route("**/api/products?**", (route) =>
    route.fulfill({ json: { items: [wheel, tyre], total: 2 } }),
  );
  await page.route("**/api/products/" + product.id, (route) =>
    route.fulfill({ json: wheel }),
  );
  await page.goto("/");
  const cards = page.locator(".product");
  await expect(cards).toHaveCount(2);
  await expect(
    cards.locator('svg.wheel-art[viewBox="0 0 200 180"]'),
  ).toHaveCount(2);
  await expect(cards.first().locator(".product-highlights")).toContainText(
    "ET 0",
  );
  await expect(cards.last().locator(".product-highlights")).toContainText(
    "80%",
  );
  await expect(
    cards.last().locator('.product-highlights svg[aria-hidden="true"]'),
  ).toHaveCount(2);
  await cards.first().locator("summary").press("Enter");
  await expect(cards.first().locator("dt svg")).toHaveCount(3);
  await expect(cards.last().locator("dt svg")).toHaveCount(3);
  await expect(cards.first()).not.toContainText("private");
  await cards.first().locator("h3 a").click();
  const table = page.getByRole("table", { name: "Характеристики товара" });
  await expect(table.locator("th svg")).toHaveCount(3);
  await expect(page.locator(".product-description")).toHaveCount(0);
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const rows = await table
      .locator("tr")
      .evaluateAll((rows) =>
        rows.map((row) => row.getBoundingClientRect().top),
      );
    expect(rows[0] === rows[1]).toBe(width >= 761);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});

test("category icons react to hover and keyboard selection unless motion is reduced", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.route("**/api/products?**", (route) =>
    route.fulfill({ json: { items: [product], total: 1 } }),
  );
  await page.goto("/");
  const links = page.locator(".category-link");
  const grid = links.filter({ hasText: "Все товары" });
  const battery = links.filter({ hasText: "АКБ" });
  await grid.hover();
  await expect(grid.locator("svg")).toHaveCSS("animation-name", "shuffle-grid");
  const tiles = grid.locator("rect");
  await expect(tiles).toHaveCount(4);
  for (const tile of await tiles.all())
    await expect(tile).toHaveCSS("animation-name", "shuffle-tile");
  await battery.press("Enter");
  await expect(battery).toHaveAttribute("aria-current", "page");
  const plus = battery.locator(".battery-plus");
  const minus = battery.locator(".battery-minus");
  await expect(plus).toHaveCSS("animation-name", "battery-bounce");
  await expect(minus).toHaveCSS("animation-name", "battery-bounce");
  await expect(minus).not.toHaveCSS("animation-delay", "0s");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(plus).toHaveCSS("animation-name", "none");
  await expect(minus).toHaveCSS("animation-name", "none");
  await grid.hover();
  await expect(grid.locator("svg")).toHaveCSS("animation-name", "none");
  await expect(tiles.first()).toHaveCSS("animation-name", "none");
});

test("wheel and gallery motion respect reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.route("**/api/products?**", (route) =>
    route.fulfill({ json: { items: [product], total: 1 } }),
  );
  await page.route("**/api/products/selection?**", (route) =>
    route.fulfill({ json: { diameters: [], sizes: [] } }),
  );
  await page.route("**/api/products/" + product.id, (route) =>
    route.fulfill({
      json: {
        ...product,
        images: [{ url: "/media/a.svg" }, { url: "/media/b.svg" }],
      },
    }),
  );
  await page.route("**/media/*.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>',
    }),
  );
  await page.goto("/");
  await expect(page.locator(".product")).toHaveCount(1);
  const rim = page.locator(".product .wheel-art > g");

  const hub = page.locator(".product .wheel-art circle").last();
  const center = () =>
    hub.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return box.x + box.width / 2;
    });
  const x = await center();
  await rim.hover();
  await expect(rim).toHaveCSS("rotate", "8deg");
  expect(Math.abs((await center()) - x)).toBeLessThan(1);
  const category = page.locator(".category-link").filter({ hasText: "Диски" });
  await category.press("Enter");
  await expect(category.locator("svg")).toHaveCSS(
    "animation-name",
    "select-wheel",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(category.locator("svg")).toHaveCSS("animation-name", "none");
  await rim.hover();
  await expect(rim).toHaveCSS("rotate", "none");
  await page.locator(".product h3 a").click();
  const photo = page.locator(".product-page-gallery .catalog-photo-link img");
  await expect(photo).toHaveAttribute("src", "/media/a.svg");
  await photo.hover();
  await expect(photo).toHaveCSS("scale", "none");
  await page.getByRole("button", { name: /Следующее фото/ }).press("Enter");
  await expect(photo).toHaveAttribute("src", "/media/b.svg");
  await photo.evaluate((img) => img.decode());
  expect(await photo.evaluate((img) => img.getAnimations().length)).toBe(0);
});
