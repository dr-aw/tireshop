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
