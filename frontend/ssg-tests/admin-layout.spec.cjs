const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

for (const width of [320, 390, 1280]) {
  test(`staff can move from a request to catalog editing at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 820 });
    const order = {
      id: "00000000-0000-4000-8000-000000000001",
      customer_name: "Тестовый покупатель",
      phone: "+79991234567",
      created_at: "2026-06-15T12:00:00Z",
      status: "created",
      total_rub: 1000,
      items: [],
    };
    await page.route("**/api/admin/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const json = path.endsWith("/session")
        ? { username: "tester" }
        : path.endsWith("/requests")
          ? { items: [order] }
          : path.endsWith(order.id)
            ? { request: order, history: [] }
            : {
                items: [
                  {
                    id: "test-product",
                    name: "Тестовый товар",
                    available: true,
                    version: 1,
                    unit_price_rub: 1200,
                    stock: 3,
                  },
                ],
                total: 1,
              };
      return route.fulfill({ json });
    });
    const fits = async () =>
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    await page.goto("/administrator");
    await expect(page.getByText(order.customer_name)).toBeVisible();
    await fits();
    const open = page.getByRole("button", { name: "Открыть", exact: true });
    if (width === 390)
      await page.screenshot({
        path: test.info().outputPath("requests-mobile.png"),
      });
    const box = await open.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await open.click();
    await expect(
      page.getByRole("heading", { name: "Состав заявки" }),
    ).toBeVisible();
    await fits();
    await page.getByRole("button", { name: "Закрыть", exact: true }).click();
    await page
      .getByRole("button", { name: "Каталог и остатки", exact: true })
      .click();
    const edit = page.getByRole("button", { name: "Изменить", exact: true });
    await expect(edit).toBeVisible();
    if (width === 390)
      await page.screenshot({
        path: test.info().outputPath("products-mobile.png"),
      });
    const editBox = await edit.boundingBox();
    expect(editBox.x + editBox.width).toBeLessThanOrEqual(width);
    await edit.click();
    await expect(page.getByLabel("Название", { exact: true })).toHaveValue(
      "Тестовый товар",
    );
    await page.getByRole("button", { name: "Закрыть", exact: true }).click();
    const filters = page.locator(".admin-filter-panel");
    await expect(filters).toHaveJSProperty("open", width > 640);
    if (width <= 640) await filters.locator("summary").click();
    await expect(
      filters.getByRole("button", { name: "Применить" }),
    ).toBeVisible();
    await fits();
    await page.getByRole("button", { name: "Добавить товар" }).click();
    await page.getByLabel("Название", { exact: true }).fill("Тестовая шина");
    await fits();
    await page.getByRole("button", { name: "Закрыть", exact: true }).click();
  });
}
