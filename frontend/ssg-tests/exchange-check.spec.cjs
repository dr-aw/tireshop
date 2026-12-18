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
          changes: [
            { field: "Количество", before: "0", after: "2" },
            { field: "Цена", before: "120", after: "90" },
            { field: "Описание", before: "", after: "Новое описание" },
            { field: "Доступность", before: "Отключён", after: "Доступен" },
          ],
        },
        {
          key: "new",
          sku: "SN-1712",
          name: "Новая позиция",
          status: "add",
          changes: [
            { field: "Артикул", before: "", after: "SN-1712" },
            { field: "Вылет", before: "", after: "127" },
          ],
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
        return route.fulfill({ json: { username: "tester", role: "admin" } });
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
    if (width <= 560)
      await page.getByRole("button", { name: "Ещё", exact: true }).click();
    await page.getByRole("button", { name: "Обмен XLSX" }).click();
    await page
      .getByRole("button", { name: "Скачать товары в продаже" })
      .click();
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
    const selectAll = page.getByRole("button", {
      name: "Выделить все",
      exact: true,
    });
    const clearAll = page.getByRole("button", {
      name: "Снять все",
      exact: true,
    });
    await selectAll.click();
    await expect(page.locator(".exchange-rows input:checked")).toHaveCount(2);
    await page.getByRole("searchbox").fill("001");
    await clearAll.click();
    await expect(selectAll).toBeEnabled();
    await page.getByRole("searchbox").fill("");
    await expect(page.locator(".exchange-add input")).toBeChecked();
    await selectAll.click();
    await clearAll.click();
    await expect(page.locator(".exchange-rows input:checked")).toHaveCount(0);
    const added = page.locator(".exchange-rows .exchange-add");
    await added.locator("summary").click();
    await expect(added.locator("dt")).toHaveText(["Артикул", "Вылет"]);
    await expect(added.locator("dd")).toHaveText(["SN-1712", "127"]);
    await expect(added.getByText("Сейчас в каталоге")).toHaveCount(0);
    await expect(added.getByText("Из файла")).toHaveCount(0);
    const summary = page.locator("summary").first();
    for (const field of ["Количество ↑ 2", "Цена ↓ 90", "Описание"])
      await expect(summary.getByText(field, { exact: true })).toBeVisible();
    await expect(
      summary
        .locator(".exchange-fields")
        .getByText("Был отключён → будет включён"),
    ).toBeVisible();
    await expect(
      page.getByText("Новое описание", { exact: true }),
    ).toBeHidden();
    const filters = page.getByRole("group", { name: "Фильтр по статусу" });
    const colors = await filters
      .locator(".exchange-add, .exchange-update, .exchange-disable")
      .evaluateAll((buttons) =>
        buttons.map((button) => getComputedStyle(button).backgroundColor),
      );
    expect(new Set(colors).size).toBe(3);
    await filters.getByRole("button", { name: /К изменению/ }).click();
    await expect(page.getByText("A3: пустой артикул")).toBeHidden();
    await summary.press("Enter");
    await expect(page.locator(".exchange-changes dd").first()).toContainText(
      "0",
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await page.getByRole("searchbox").fill("001");
    await page
      .getByRole("checkbox", { name: "Выбрать изменение для 001" })
      .click();
    await expect(
      page.getByRole("checkbox", { name: "Выбрать изменение для 001" }),
    ).toBeChecked();
    await page.reload();
    if (width <= 560)
      await page.getByRole("button", { name: "Ещё", exact: true }).click();
    await page.getByRole("button", { name: "Обмен XLSX" }).click();
    await expect(page.getByRole("searchbox")).toHaveValue("001");
    await expect(
      page.getByRole("checkbox", { name: "Выбрать изменение для 001" }),
    ).toBeChecked();
    await page.getByRole("button", { name: "Проверить итоги" }).click();
    await page.getByRole("button", { name: "Подтвердить применение" }).click();
    await expect(
      page.getByText("Данные изменились.", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("checkbox", { name: "Выбрать изменение для 001" }),
    ).not.toBeChecked();
    await page
      .getByRole("checkbox", { name: "Выбрать изменение для 001" })
      .click();
    await page.getByRole("button", { name: "Проверить итоги" }).click();
    await page.getByRole("button", { name: "Подтвердить применение" }).click();
    await expect(page.getByText("Изменения применены")).toBeVisible();
  });
}
