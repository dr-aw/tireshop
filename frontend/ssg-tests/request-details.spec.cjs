const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

test("request items, status history and elapsed time on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install({ time: new Date("2026-01-01T10:00:59Z") });
  const item = {
    product_id: "tyre",
    name: "Тестовая шина",
    unit_price_rub: 100,
    quantity: 1,
  };
  const request = {
    id: "order",
    customer_name: "Покупатель",
    phone: "+79991234567",
    created_at: "2026-01-01T10:00:00Z",
    status: "delivery",
    items: [item],
    total_rub: 100,
    version: 2,
  };
  await page.route("**/api/admin/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses = {
      "/api/admin/session": { username: "tester", role: "admin" },
      "/api/admin/requests": { items: [request], created_count: 0 },
      "/api/admin/requests/order": {
        request,
        history: [
          {
            before: { ...request, status: "created" },
            after: request,
            actor: "tester",
            created_at: request.created_at,
          },
        ],
      },
      "/api/admin/products": {
        items: [
          {
            id: "tyre",
            name: item.name,
            stock: 2,
            image_url: "/media/tyre-1280-v1.webp",
          },
        ],
        total: 1,
      },
    };
    return route.fulfill({ json: responses[path] });
  });
  await page.route("**/media/tyre-320-v1.webp", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>',
    }),
  );
  await page.goto("/administrator");
  await expect(page.locator("time")).toContainText(/назад/);
  await page.clock.fastForward(2000);
  await expect(page.locator("time")).toContainText("1 минуту назад");
  await page.getByRole("button", { name: "Открыть", exact: true }).click();
  await expect(page.locator(".admin-line img")).toHaveAttribute(
    "src",
    /tyre-320-v1.webp/,
  );
  const status = page.getByLabel("Статус", { exact: true });
  await expect(status).toHaveClass(/delivery/);
  await status.selectOption("delivered");
  await expect(status).toHaveClass(/delivered/);
  await page.clock.fastForward(3600000);
  const createdAt = page.locator(".admin-editor > p time");
  await expect(createdAt).toContainText("1 час назад");
  await page.clock.fastForward(86400000);
  await expect(createdAt).toContainText("1 день назад");
  const history = page.locator(".admin-editor summary");
  await expect(history.locator(".admin-status.created")).toHaveText("Создано");
  await expect(history.locator(".admin-status.delivery")).toHaveText(
    "Доставка",
  );
});

test("request status filters keep the global count when the API omits it", async ({
  page,
}) => {
  const requests = [
    ...Array.from({ length: 51 }, (_, index) => ({
      id: `delivery-${index}`,
      status: "delivery",
      customer_name: `Доставка ${index}`,
    })),
    { id: "delivered", status: "delivered", customer_name: "Получил заказ" },
    { id: "created", status: "created", customer_name: "Новая заявка" },
  ].map((request) => ({
    ...request,
    created_at: "2026-01-01T10:00:00Z",
    phone: "+79991234567",
    total_rub: 100,
  }));
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({ json: { username: "tester", role: "admin" } }),
  );
  await page.route("**/api/admin/requests?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset"));
    const statuses = params.getAll("status");
    const matches = statuses.length
      ? requests.filter((request) => statuses.includes(request.status))
      : requests;
    return route.fulfill({
      json: {
        items: matches.slice(offset, offset + 50),
        has_more: matches.length > offset + 50,
      },
    });
  });

  await page.goto("/administrator");
  const navigation = page.getByRole("button", {
    name: "Продажи (1)",
    exact: true,
  });
  await expect(navigation).toBeEnabled();
  const filters = page.getByRole("group", { name: "Статус" });
  const delivery = filters.getByRole("button", { name: "Доставка" });
  const delivered = filters.getByRole("button", { name: "Доставлено" });
  const next = page.getByRole("button", { name: "Далее →" });
  await delivery.focus();
  await delivery.press("Space");
  await expect(delivery).toHaveAttribute("aria-pressed", "true");
  await next.click();
  await expect(page.getByText("Страница 2")).toBeVisible();
  await expect(page.getByRole("row", { name: /Доставка 50/ })).toBeVisible();
  await expect(page.getByText("Получил заказ")).toHaveCount(0);
  await expect(next).toBeDisabled();
  await expect(navigation).toBeEnabled();

  await delivered.click();
  await expect(delivered).toHaveAttribute("aria-pressed", "true");
  await expect(delivery).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Страница 1")).toBeVisible();
  await next.click();
  await expect(page.getByText("Получил заказ")).toBeVisible();
  await expect(page.getByRole("row", { name: /Доставка 50/ })).toBeVisible();

  await delivery.click();
  await expect(delivery).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("row", { name: /Доставка 50/ })).toHaveCount(0);
  await delivered.click();
  await expect(delivered).toHaveAttribute("aria-pressed", "false");
  await expect(next).toBeEnabled();
  await expect(navigation).toBeEnabled();
});

test("daily sales headings skip empty days and fit a phone", async ({
  page,
}) => {
  const items = ["12", "12", "11", "10"].map((day, index) => ({
    id: "sale-" + index,
    day: "2026-12-" + day,
    created_at: "2026-12-" + day + "T02:00:00Z",
    status: day === "11" ? "cancelled" : "delivered",
    channel: "direct",
    seller: "tester",
    total_rub: 15000,
  }));
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({ json: { username: "tester", role: "operator" } }),
  );
  await page.route("**/api/admin/requests?*", (route) =>
    route.fulfill({
      json: {
        items,
        created_count: 0,
        daily: {
          "2026-12-12": { quantity: "4", total_rub: "30000" },
          "2026-12-10": { quantity: "1", total_rub: "15000" },
        },
      },
    }),
  );
  await page.goto("/administrator");
  const headings = page.locator(".sales-day");
  await expect(headings.locator("time")).toHaveText([
    "12 декабря 2026",
    "10 декабря 2026",
  ]);
  await expect(headings.first()).toContainText(
    "Продано позиций 4 на сумму 30 000 руб.",
  );
  await expect(headings.first().locator("strong").first()).toHaveCSS(
    "color",
    "rgb(8, 116, 65)",
  );
  await page.setViewportSize({ width: 320, height: 740 });
  await expect(headings.last()).toBeVisible();
  expect(
    await page
      .locator(".admin-table-wrap")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});
