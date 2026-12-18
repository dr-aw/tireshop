const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

for (const role of ["operator", "viewer"]) {
  test(
    role + " has limited controls and can change their password",
    async ({ page }) => {
      await page.emulateMedia({
        colorScheme: role === "viewer" ? "dark" : "light",
      });
      await page.setViewportSize({ width: 320, height: 720 });
      let checks = 0;
      await page.route("**/api/admin/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/ready")) {
          checks++;
          if (checks > 3) return route.fulfill({ json: { status: "ready" } });
          if (path.includes("/exchange/"))
            return route.fulfill({ status: 503 });
          if (path.includes("/products/"))
            return route.fulfill({ body: "<html></html>" });
          return route.fulfill({ json: { status: "ready" } });
        }
        if (path.endsWith("products"))
          return route.fulfill({
            json: {
              items: [
                {
                  id: "synthetic",
                  name: "Test product",
                  stock: 5,
                  unit_price_rub: 100,
                  version: 1,
                  available: true,
                },
              ],
              total: 1,
            },
          });
        const json = path.endsWith("session")
          ? { username: "employee", role }
          : path.endsWith("materials")
            ? []
            : { items: [], total: 0 };
        return route.fulfill({ json });
      });
      await page.goto("/administrator");
      const button = (name) => page.getByRole("button", { name, exact: true });
      await expect(button("Новая продажа")).toHaveCount(
        role === "operator" ? 1 : 0,
      );
      await expect(button("Финансы")).toHaveCount(role === "viewer" ? 0 : 1);
      await button("Каталог и остатки").click();
      await expect(button("Добавить товар")).toHaveCount(0);
      await expect(button("Порядок витрины")).toHaveCount(0);
      await expect(
        button("Поставить первым на витрине: Test product"),
      ).toHaveCount(0);
      await expect(button("Продать")).toHaveCount(role === "operator" ? 1 : 0);
      if (role === "operator") {
        await button("Продать").click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toContainText("Test product");
        await expect(dialog.getByLabel("Количество")).toHaveValue("1");
        await expect(button("Продать и списать")).toBeEnabled();
        expect(
          await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth),
        ).toBe(true);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      }
      await button("Открыть").click();
      await expect(
        page.getByRole("heading", { name: "Просмотр товара" }),
      ).toBeVisible();
      await expect(button("Сохранить товар")).toHaveCount(0);
      await expect(page.getByLabel("Название", { exact: true })).toBeDisabled();
      await button("Закрыть").click();
      await expect(button("Задачи")).toHaveCount(role === "viewer" ? 0 : 1);
      if (role === "operator") await button("Ещё").click();
      await button("Материалы").click();
      await expect(page.getByText("В блоге пока нет статей.")).toBeVisible();
      const selected = page.locator(
        '.materials-sections [aria-pressed="true"]',
      );
      await expect(selected).toHaveCSS("background-color", "rgb(201, 35, 50)");
      await expect(selected).toHaveCSS("font-weight", "700");
      if (role === "viewer") {
        await expect(button("Обмен XLSX")).toHaveCount(0);
        await expect(button("Новая статья")).toHaveCount(0);
      } else {
        await button("Новая статья").click();
        await expect(button("Сохранить черновик")).toBeVisible();
        await expect(button("Опубликовать")).toHaveCount(0);
        await button("Ещё").click();
        await button("Обмен XLSX").click();
        await expect(page.locator('input[type="file"]')).toHaveCount(0);
        await expect(page.locator(".exchange-panel button")).toBeVisible();
      }
      expect(checks).toBe(0);
      await page.clock.install();
      await page.clock.pauseAt(new Date(Date.now() + 1000));
      await button("Настройки").click();
      const services = page.getByRole("list", { name: "Доступность сервисов" });
      await expect(services).toContainText("HTTP 503");
      await expect(services).toContainText("Неверный ответ");
      await expect(services.getByRole("img", { name: "Доступен" })).toHaveCount(
        1,
      );
      expect(
        await services.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.clock.fastForward(5999);
      expect(checks).toBe(3);
      await page.clock.fastForward(1);
      await expect(services.getByRole("img", { name: "Доступен" })).toHaveCount(
        3,
      );
      await button("Закрыть настройки").click();
      await expect(services).toHaveCount(0);
      await page.clock.fastForward(12000);
      expect(checks).toBe(6);
      await page.clock.resume();
      await button("Настройки").click();
      await expect.poll(() => checks).toBe(9);
      await expect(button("Управление ролями и пользователями")).toHaveCount(0);
      await expect(button("Просмотреть роли")).toHaveCount(0);
      await button("Сменить пароль").click();
      await page.getByLabel("Текущий пароль").fill("synthetic-test-password");
      const password = page.getByLabel("Новый пароль", { exact: true });
      await expect(password).toHaveAttribute("autocomplete", "new-password");
      await password.fill("😀".repeat(14));
      await button("Сменить пароль").click();
      await expect(page.getByRole("alert")).toContainText("15 символов");
      await button("Сгенерировать").click();
      await button("Показать пароль").last().click();
      await expect(password).toHaveAttribute("type", "text");
      await expect(page.getByLabel("Текущий пароль")).toHaveAttribute(
        "type",
        "password",
      );
      await button("Скрыть пароль").click();
      expect((await password.inputValue()).length).toBe(18);
      expect(
        await page
          .locator("dialog")
          .evaluate((d) => d.scrollWidth <= d.clientWidth),
      ).toBe(true);
      await button("Сменить пароль").click();
      await expect(button("Войти")).toBeVisible();
      const loginPassword = page.getByLabel("Пароль", { exact: true });
      await loginPassword.fill("test-secret");
      await button("Показать пароль").click();
      await expect(loginPassword).toHaveAttribute("type", "text");
      await button("Скрыть пароль").click();
      await expect(loginPassword).toHaveAttribute("type", "password");
      await expect(loginPassword).toHaveValue("test-secret");
      await expect(page.getByRole("status")).toContainText("Пароль изменён");
    },
  );
}

test("staff table fits a phone and allows repeated characters in a new password", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const admin = { username: "admin", role: "admin", active: true, version: 1 };
  const staff = {
    username: "u".repeat(80),
    role: "viewer",
    active: false,
    version: 2,
    disabled_by: "admin",
    disabled_at: "2026-11-02T11:00:00Z",
  };
  await page.route("**/api/admin/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/users") && route.request().method() === "POST") {
      const data = route.request().postDataJSON();
      if (data.password !== "a".repeat(15))
        return route.fulfill({ status: 422, json: {} });
      staff.active = true;
      return route.fulfill({ json: { restored: true } });
    }
    return route.fulfill({
      json: path.endsWith("/session")
        ? admin
        : path.endsWith("/users")
          ? [admin, staff]
          : { items: [], created_count: 0 },
    });
  });
  await page.goto("/administrator");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Настройки").click();
  await button("Управление ролями и пользователями").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Наблюдатель")).toBeVisible();
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(
    true,
  );
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    const dark = theme === "dark";
    await expect(dialog.getByText("Активен", { exact: true })).toHaveCSS(
      "color",
      dark ? "rgb(135, 214, 160)" : "rgb(19, 114, 58)",
    );
    await expect(dialog.getByText("Отключён", { exact: true })).toHaveCSS(
      "color",
      dark ? "rgb(255, 147, 153)" : "rgb(179, 28, 41)",
    );
    await expect(button("Просмотреть роли")).toHaveCSS(
      "background-color",
      "rgb(255, 207, 68)",
    );
    await button("Просмотреть роли").click();
    const table = dialog.getByRole("table", { name: "Права доступа" });
    await expect(table.getByRole("columnheader")).toHaveText([
      "Возможность",
      "Администратор",
      "Оператор",
      "Наблюдатель",
    ]);
    const rights = [
      "111",
      "100",
      "111",
      "110",
      "110",
      "110",
      "110",
      "100",
      "110",
      "100",
      "100",
      "110",
      "100",
      "111",
      "100",
    ].join("");
    await expect(table.getByRole("cell")).toHaveText(
      [...rights].map((value) => (value === "1" ? "Да" : "Нет")),
    );
    await expect(table.getByRole("cell").nth(0)).toHaveCSS(
      "background-color",
      dark ? "rgb(23, 48, 37)" : "rgb(216, 245, 225)",
    );
    await expect(table.getByRole("cell").nth(4)).toHaveCSS(
      "background-color",
      dark ? "rgb(53, 30, 39)" : "rgb(255, 225, 227)",
    );
    expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(
      true,
    );
    await expect(button("Назад").locator("svg")).toBeVisible();
    await button("Назад").click();
    await expect(button("Восстановить")).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  await page.setViewportSize({ width: 320, height: 720 });
  await button("Восстановить").click();
  await page.getByLabel("Новый пароль", { exact: true }).fill("a".repeat(15));
  await button("Восстановить").click();
  await expect(dialog.getByText(/снова активна/)).toBeVisible();
});
