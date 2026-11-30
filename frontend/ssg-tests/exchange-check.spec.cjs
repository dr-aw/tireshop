const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);
for (const width of [360, 1280]) {
  test(`exchange review at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    let preview = {
      id: "test",
      kind: "tyre",
      revision: 1,
      applied: false,
      selected: [],
      rows: [
        {
          key: "one",
          sku: "001",
          name: "Шина",
          status: "update",
          changes: [{ field: "stock", before: 0, after: 2 }],
        },
        {
          key: "two",
          sku: "",
          name: "Ошибка",
          status: "error",
          message: "A3: пустой артикул",
          changes: [],
        },
      ],
    };
    let conflicted = false;
    await page.route("**/api/admin/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/session"))
        return route.fulfill({ json: { username: "tester" } });
      if (path.endsWith("/requests"))
        return route.fulfill({ json: { items: [] } });
      expect(request.headers()["x-admin-request"]).toBe("1");
      if (path.endsWith("/exports"))
        return route.fulfill({
          json: { id: "export", tyre: "/tyre.xlsx", wheel: "/wheel.xlsx" },
        });
      if (path.endsWith("/imports")) {
        expect(request.postData()).toBe("synthetic bytes");
        expect(request.headers()["content-type"]).toContain("spreadsheetml");
      }
      if (path.endsWith("/decisions")) {
        const { revision, selected } = request.postDataJSON();
        expect(revision).toBe(preview.revision);
        preview = { ...preview, selected, revision: revision + 1 };
      }
      if (path.endsWith("/apply")) {
        expect(request.postDataJSON()).toEqual({ revision: preview.revision });
        if (!conflicted) {
          conflicted = true;
          preview = {
            ...preview,
            selected: [],
            revision: preview.revision + 1,
          };
          return route.fulfill({ status: 409, json: {} });
        }
        preview = { ...preview, applied: true };
      }
      return route.fulfill({ json: preview });
    });
    await page.goto("/administrator");
    await page.getByRole("button", { name: "Обмен XLSX" }).click();
    await page.getByRole("button", { name: "Скачать весь каталог" }).click();
    await expect(
      page.getByRole("link", { name: "Скачать шины (.xlsx)" }),
    ).toHaveAttribute("href", /tyre.xlsx$/);
    await expect(
      page.getByRole("link", { name: "Скачать диски (.xlsx)" }),
    ).toHaveAttribute("href", /wheel.xlsx$/);
    await page.locator("input[type=file]").setInputFiles({
      name: "test.xlsx",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("synthetic bytes"),
    });
    await page.getByRole("button", { name: "Загрузить для проверки" }).click();
    await expect(page.getByText("A3: пустой артикул")).toBeVisible();
    await page.locator("summary").first().press("Enter");
    await expect(page.locator(".exchange-changes dd").first()).toContainText(
      "0",
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await page.getByRole("searchbox").fill("001");
    await page.getByRole("checkbox").click();
    await expect(page.getByRole("checkbox")).toBeChecked();
    await page.reload();
    await page.getByRole("button", { name: "Обмен XLSX" }).click();
    await expect(page.getByRole("searchbox")).toHaveValue("001");
    await expect(page.getByRole("checkbox")).toBeChecked();
    await page.getByRole("button", { name: "Проверить итоги" }).click();
    await page.getByRole("button", { name: "Подтвердить применение" }).click();
    await expect(
      page.getByText("Данные изменились.", { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole("checkbox")).not.toBeChecked();
    await page.getByRole("checkbox").click();
    await page.getByRole("button", { name: "Проверить итоги" }).click();
    await page.getByRole("button", { name: "Подтвердить применение" }).click();
    await expect(page.getByText("Изменения применены")).toBeVisible();
  });
}
