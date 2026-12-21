const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const version = readFileSync(
  resolve(__dirname, "../../VERSION"),
  "utf8",
).trim();
const history = readFileSync(resolve(__dirname, "../../CHANGELOG.md"), "utf8")
  .split(/^## /m)
  .slice(1, 6)
  .map((section) => {
    const [number, ...lines] = section.split("\n");
    return {
      number,
      changes: lines
        .filter((line) => line.startsWith("- "))
        .map((line) => line.slice(2)),
    };
  });

const releaseTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Irkutsk",
  dateStyle: "long",
  timeStyle: "short",
});

for (const width of [320, 390, 1280]) {
  test(`staff can move from a request to catalog editing at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 820 });
    await page.emulateMedia({
      colorScheme: width === 390 ? "dark" : "light",
      reducedMotion: width === 320 ? "reduce" : "no-preference",
    });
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
        ? { username: "tester", role: "admin" }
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
    const name = `Что нового в версии ${version}`;
    const release = page.getByRole("button", { name });
    await expect(release).toHaveText(`v${version}`);
    await expect(release).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".admin-brand a")).toHaveText("tireshop");
    await expect(page.getByRole("button", { name: "Выйти" })).toBeInViewport({
      ratio: 1,
    });
    await release.click();
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog.locator("time")).toHaveText(
      /\d+ [а-я]+ \d{4} г\..*\d{2}:\d{2}$/,
    );
    await expect(dialog.locator(".admin-release-date")).toContainText(
      /Выпуск от|Сборка от/,
    );
    const versions = page
      .getByRole("group", { name: "Версии" })
      .getByRole("button");
    await expect(versions).toHaveText(
      history.map(({ number }) => "v" + number),
    );
    for (const { number, changes } of history) {
      await page
        .getByRole("button", { name: "v" + number, exact: true })
        .click();
      await expect(page.getByRole("dialog").getByRole("listitem")).toHaveText(
        changes,
      );
      const published = JSON.parse(
        process.env.STOREFRONT_RELEASE_DATES || "{}",
      )["v" + number];
      const date = page.getByRole("dialog").locator(".admin-release-date");
      const time = date.locator("time");
      if (published) {
        await expect(date).toContainText("Выпуск от");
        await expect(time).toHaveAttribute("datetime", published);
      }
      if (await time.count()) {
        const timestamp = await time.getAttribute("datetime");
        await expect(time).toHaveText(releaseTime.format(new Date(timestamp)));
      }
      await fits();
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const nav = page.getByRole("navigation", {
      name: "Разделы администрирования",
    });
    const tabs = nav.getByRole("button");
    await expect(tabs).toHaveCount(width <= 560 ? 5 : 6);
    expect(
      await tabs.evaluateAll(
        (buttons) => new Set(buttons.map((b) => b.offsetTop)).size,
      ),
    ).toBe(1);
    const channel = page.getByRole("combobox", { name: "Канал продажи" });
    const avito = page.waitForRequest(
      (r) => new URL(r.url()).searchParams.get("channel") === "avito",
    );
    if (width < 700) {
      await channel.selectOption("avito");
      await expect(channel).toHaveValue("avito");
    } else {
      await page.getByRole("button", { name: "Авито" }).click();
      await expect(page.getByRole("button", { name: "Авито" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
    await avito;
    const open = page.getByRole("button", { name: "Открыть", exact: true });
    if (width === 390)
      await page.screenshot({
        path: test.info().outputPath("requests-mobile.png"),
      });
    const box = await open.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(820);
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
    expect(editBox.y + editBox.height).toBeLessThanOrEqual(820);
    await page.getByRole("button", { name: "Продать", exact: true }).click();
    const sale = page.getByRole("dialog", { name: "Новая продажа" });
    if (width === 320) await expect(sale).toHaveCSS("animation-name", "none");
    await expect(
      sale.getByRole("button", { name: "Продать и списать" }),
    ).toBeInViewport({ ratio: 1 });
    await sale.getByRole("button", { name: "Закрыть продажу" }).click();
    await edit.click();
    await expect(page.getByLabel("Название", { exact: true })).toHaveValue(
      "Тестовый товар",
    );
    await page.getByRole("button", { name: "Закрыть", exact: true }).click();
    const filters = page.locator(".admin-filter-panel");
    await expect(filters).toHaveJSProperty("open", false);
    const quick = page.getByRole("group", { name: "Быстрые фильтры" });
    await expect(quick.getByRole("button")).toHaveCount(5);
    await expect(
      quick.getByRole("button", { name: "В продаже" }),
    ).toHaveAttribute("aria-pressed", "true");
    for (const [name, key, value] of [
      ["Архив", "stock_max", "0"],
      ["Без фото", "without_photo", "true"],
      ["Скрытые", "visibility", "hidden"],
    ]) {
      const button = quick.getByRole("button", { name });
      const sent = page.waitForRequest(
        (r) => new URL(r.url()).searchParams.get(key) === value,
      );
      await button.click();
      await sent;
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await expect(filters).toHaveJSProperty("open", false);
    }
    await filters.locator("summary").click();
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

test("request badge counts all legacy pages and clears after refresh", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const statuses = Array.from({ length: 51 }, (_, index) =>
    index % 50 === 0 ? "created" : "delivered",
  );
  await page.route("**/api/admin/session", (route) =>
    route.fulfill({ json: { username: "tester", role: "admin" } }),
  );
  await page.route("**/api/admin/requests?**", (route) => {
    const offset = Number(
      new URL(route.request().url()).searchParams.get("offset"),
    );
    return route.fulfill({
      json: {
        items: statuses.slice(offset, offset + 50).map((status, i) => ({
          id: String(offset + i),
          status,
          created_at: "2026-12-01T10:00:00Z",
          customer_name: "Тест",
          phone: "+79991234567",
          total_rub: 100,
        })),
      },
    });
  });
  await page.goto("/administrator");
  const tab = page
    .getByRole("navigation")
    .getByRole("button", { name: /^Продажи/ });
  await expect(tab).toHaveAccessibleName("Продажи (2)");
  statuses[50] = "delivery";
  await page.getByRole("button", { name: "Обновить данные" }).click();
  await expect(tab).toHaveAccessibleName("Продажи (1)");
  statuses[0] = "delivery";
  await page.getByRole("button", { name: "Обновить данные" }).click();
  await expect(tab).toHaveAccessibleName("Продажи");
});

test("bell opens the matching release and request", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 820 });
  const previous = history[1];
  const order = {
    id: "req",
    customer_name: "Покупатель",
    phone: "+79000000000",
    created_at: "2026-12-01T11:00:00Z",
    status: "created",
    total_rub: 1000,
    items: [],
  };
  const items = [
    { kind: "release", id: "a", subject: previous.number },
    { kind: "request", id: "b", subject: order.id },
  ].map((item) => ({ ...item, created_at: order.created_at, unread: true }));
  await page.route("**/api/admin/**", (route) => {
    const path = new URL(route.request().url()).pathname.slice(
      "/api/admin/".length,
    );
    const unread = items.some((item) => item.unread);
    if (path === "session")
      return route.fulfill({
        json: { role: "admin", username: "staff", unread },
      });
    if (path === "notifications/inbox")
      return route.fulfill({ json: { items, unread, has_more: false } });
    if (path === "notifications/inbox/read") {
      items.find(
        (item) => item.id === route.request().postDataJSON().id,
      ).unread = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "requests/req")
      return route.fulfill({ json: { request: order, history: [] } });
    return route.fulfill({ json: { items: [], created_count: 0 } });
  });
  await page.goto("/administrator");
  const bell = page.getByRole("button", {
    name: "Уведомления, есть непрочитанные",
  });
  await bell.click();
  await page.getByRole("button", { name: "Что нового", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("listitem")).toHaveText(
    previous.changes,
  );
  await page.keyboard.press("Escape");
  await bell.click();
  await page.getByRole("button", { name: "Открыть заявку" }).click();
  await expect(
    page.getByRole("heading", { name: "Состав заявки" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Уведомления", exact: true }),
  ).toBeVisible();
});
