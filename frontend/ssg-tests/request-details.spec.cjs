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
      "/api/admin/session": { username: "tester" },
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
