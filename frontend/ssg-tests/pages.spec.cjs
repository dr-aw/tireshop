const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);
test("catalog snippets describe the shop and leave full descriptions to product pages", async ({
  browser,
  request,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const descriptions = new Set();
  for (const [path, heading] of [
    ["/", "Грузовые шины, диски и аккумуляторы в Иркутске"],
    ["/catalog/tires/", "Новые и б/у грузовые шины в Иркутске"],
    ["/catalog/wheels/", "Новые и б/у грузовые диски в Иркутске"],
    ["/catalog/batteries/", "Автомобильные аккумуляторы в Иркутске"],
  ]) {
    await page.goto(path);
    await expect(page.locator("h1")).toHaveText(heading);
    await expect(page).toHaveTitle(`${heading} — Sveshnikov Tyres`);
    const description = await page
      .locator('meta[name="description"]')
      .getAttribute("content");
    expect(description).toContain(
      path === "/catalog/batteries/" ? "АКБ" : "б/у",
    );
    expect(description).toContain("Иркутске");
    descriptions.add(description);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    const card = page.locator(".product").first();
    await expect(card.locator("noindex .material-prose")).toHaveCount(1);
    await expect(page.locator("noindex :is(h3, .price, dl)")).toHaveCount(0);
    await card.locator("summary").click();
    await expect(card.locator(".material-prose")).toBeVisible();
  }
  expect(descriptions.size).toBe(4);
  await page.locator(".product h3 a").first().click();
  await expect(page.locator("noindex")).toHaveCount(0);
  await expect(page.locator(".product-description")).toBeVisible();
  await context.close();
});

test("the storefront links one SVG favicon and serves an ICO fallback", async ({
  page,
  request,
}) => {
  await page.goto("/");
  const icon = page.locator('head link[rel="icon"]');
  await expect(icon).toHaveAttribute("type", "image/svg+xml");
  await expect(icon).toHaveAttribute("href", "/favicon.svg");
  for (const path of ["/favicon.svg", "/favicon.ico"]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^image\//);
    expect(
      await page.evaluate(async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return image.naturalWidth;
      }, path),
    ).toBeGreaterThanOrEqual(16);
  }
});

test("HTML contains crawlable catalog and real error status without JS", async ({
  browser,
  request,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.locator(".product")).toHaveCount(24);
  await expect(page.getByText("В наличии: 0", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Далее →" })).toHaveCount(0);
  await page.locator(".product h3 a").first().click();
  await expect(page.locator("h1")).toContainText("Синтетический");
  const missing = await request.get("/missing");
  expect(missing.status()).toBe(404);
  expect(await missing.text()).toContain("Страница не найдена");
  expect((await request.get("/api/missing")).status()).toBe(404);
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).not.toContain("/cart/");
  expect(sitemap).toContain("/products/");
  await context.close();
});
test("sold page links to the size and stays out of the sitemap", async ({
  request,
  page,
}) => {
  const path = "/products/10000000-0000-4000-8000-000000000001";
  const html = await (await request.get(path)).text();
  expect(html).toContain("Подобрать похожие");
  expect(html).toContain("OutOfStock");
  expect(
    html.match(
      /href="\/\?kind=tyre&amp;tyre_size=385%2F65R22.5&amp;diameter=22.5"/g,
    ),
  ).toHaveLength(2);
  expect(html).not.toContain("В корзину");
  expect(await (await request.get("/sitemap.xml")).text()).not.toContain(path);
  const query = page.waitForRequest(
    (r) => new URL(r.url()).pathname === "/api/products",
  );
  await page.goto("/?in_stock=false");
  expect(new URL((await query).url()).searchParams.get("in_stock")).toBe(
    "true",
  );
});
test("only sold batteries show the similar products action, capacity always links to the catalog", async ({
  browser,
}) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  const similar = page.getByRole("link", { name: "Подобрать похожие" });
  const capacity = page.getByRole("table").getByRole("link", { name: "95" });
  const href = "/?kind=battery&capacity_ah=95";

  await page.goto("/products/10000000-0000-4000-8000-000000000003");
  await expect(page.getByRole("button", { name: "В корзину" })).toBeVisible();
  await expect(capacity).toHaveAttribute("href", href);
  await expect(similar).toHaveCount(0);

  await page.goto("/products/10000000-0000-4000-8000-000000000006");
  await expect(page.getByText("Продано", { exact: true })).toBeVisible();
  await expect(capacity).toHaveAttribute("href", href);
  await expect(similar).toHaveAttribute("href", href);
  await page.close();
});
test("hydration preserves content, updates offers, cart persists across pages", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && /hydration|Minified React/.test(m.text()))
      errors.push(m.text());
  });
  const id = "10000000-0000-4000-8000-000000000002";
  await page.route("**/api/products/" + id, (route) =>
    route.fulfill({
      json: {
        id,
        name: "Синтетический диск 2",
        available: true,
        stock: 3,
        unit_price_rub: 12345,
        unit_label: "шт.",
        images: [],
      },
    }),
  );
  await page.goto("/products/" + id);
  await expect(page.locator(".product-page-price")).toContainText("12");
  await page.getByRole("button", { name: "В корзину", exact: true }).click();
  await page.getByRole("link", { name: /О нас/ }).click();
  await expect(page.locator(".cart-link b")).toHaveText("1");
  await page.getByRole("link", { name: /Корзина/ }).click();
  await expect(page.locator(".basket")).toContainText("Синтетический диск 2");
  await page.reload();
  await expect(page.locator(".basket")).toContainText("Синтетический диск 2");
  expect(errors).toEqual([]);
});
test("new pages responsive, menu visible and no horizontal overflow", async ({
  page,
}) => {
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of ["/about/", "/contacts/", "/blog/", "/missing"]) {
      await page.goto(path);
      await expect(page.locator("h1")).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "Главное меню" }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
  }
  await page.goto("/about/");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: ".tmp/ssg-about.png", fullPage: true });
});

test("API outage retains static product and prevents using stale stock", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => route.abort());
  await page.goto("/products/10000000-0000-4000-8000-000000000002");
  await expect(page.locator("h1")).toContainText("Синтетический");
  await expect(page.getByRole("alert")).toContainText("не подтверждены");
  await expect(
    page.getByRole("button", { name: "В корзину", exact: true }),
  ).toBeDisabled();
});

test("new checkout rechecks stock before sending a request", async ({
  page,
}) => {
  const id = "10000000-0000-4000-8000-000000000002";
  let stock = 3,
    posts = 0;
  await page.route("**/api/products/" + id, (route) =>
    route.fulfill({
      json: {
        id,
        name: "Синтетический диск 2",
        available: true,
        stock,
        unit_price_rub: 12345,
        unit_label: "шт.",
        images: [],
      },
    }),
  );
  await page.route("**/api/requests", (route) => {
    posts++;
    return route.fulfill({ status: 500, json: {} });
  });
  await page.goto("/products/" + id);
  await page.getByRole("button", { name: "В корзину", exact: true }).click();
  await page.getByLabel("Имя", { exact: true }).fill("Проверка");
  await page.getByLabel("Телефон", { exact: true }).fill("+79000000000");
  stock = 0;
  await page
    .getByRole("button", { name: "Оформить заявку", exact: true })
    .click();
  await expect(
    page.getByRole("status", { name: "Статус оформления заявки" }),
  ).toContainText("Наличие изменилось");
  expect(posts).toBe(0);
});

test("catalog text slots align and long titles retain their full text", async ({
  page,
}) => {
  const names = [
    "Короткое название",
    "Очень длинное название грузовой шины ".repeat(12),
  ];
  await page.route(/\/api\/products\?/, (route) =>
    route.fulfill({
      json: {
        total: 2,
        items: names.map((name, i) => ({
          id: `10000000-0000-4000-8000-00000000000${i + 1}`,
          name,
          unit_price_rub: 10000,
          stock: 4,
          available: true,
          unit_label: i ? "комплект (2 шт.)" : "шт.",
          details: { sku: `ALIGN-${i}`, kind: "tyre" },
          images: i ? [{ url: "/media/alignment.svg" }] : [],
        })),
      },
    }),
  );
  await page.route("**/media/alignment.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="40"/></svg>',
    }),
  );
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(page.locator(".product")).toHaveCount(2);
    const cards = page.locator(".product");
    await expect(cards.nth(1).locator("h3 a")).toHaveAttribute(
      "title",
      names[1],
    );
    await expect(cards.nth(1).locator("h3 a")).toHaveText(names[1].trim());
    await expect(cards.first().locator(".category")).toContainText(
      "Грузовая шина · ALIGN-0",
    );
    await expect(cards.first().locator(".product-stock")).not.toContainText(
      "ALIGN",
    );
    await expect(cards.nth(1).locator("img")).toHaveAttribute(
      "alt",
      names[1] + " — фото 1",
    );
    const metrics = await cards.evaluateAll((cards) =>
      cards.map((c) =>
        Object.fromEntries(
          [
            ".product-image",
            "h3",
            ".price",
            ".product-stock",
            ".product-specifications",
            ".purchase-row",
          ].map((sel) => {
            const r = c.querySelector(sel).getBoundingClientRect();
            return [sel, { top: r.top, height: r.height }];
          }),
        ),
      ),
    );
    for (const selector of Object.keys(metrics[0])) {
      expect(
        Math.abs(metrics[0][selector].top - metrics[1][selector].top),
      ).toBeLessThan(1);
      expect(
        Math.abs(metrics[0][selector].height - metrics[1][selector].height),
      ).toBeLessThan(1);
    }
    expect(
      await cards
        .nth(1)
        .locator("h3 a")
        .evaluate((e) => e.scrollHeight > e.clientHeight),
    ).toBe(true);
  }
});
