const { test, expect } = require("./catalog-admin.cjs");

test("admin curates the default order across pages without changing a buyer's explicit sort", async ({
  catalogPage: page,
}) => {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const first = "Browser filter tyre 26";
  const second = "Browser filter tyre 27";
  const dialog = page.getByRole("dialog", { name: "Порядок витрины" });
  const rows = dialog.getByRole("listitem");
  const save = button("Сохранить порядок");
  await button("Поставить первым на витрине: " + first).click();
  await expect(rows).toHaveCount(1);
  await button("Отмена").click();
  await button("Порядок витрины").click();
  await expect(dialog).toContainText("Закреплено: 0");
  await expect(save).toBeDisabled();
  for (const name of [first, second]) {
    await button("+ В начало списка").click();
    await dialog.getByLabel("Поиск товара").fill(name);
    await dialog.getByRole("button", { name: new RegExp(name) }).click();
  }
  await expect(rows.first()).toContainText(second);
  await rows.last().locator(".order-handle").dragTo(rows.first());
  await expect(rows.first()).toContainText(first);
  await page.setViewportSize({ width: 320, height: 680 });
  await button("Выше: " + second).press("Enter");
  await expect(rows.first()).toContainText(second);
  await button("В начало: " + first).click();
  await expect(rows.first()).toContainText(first);
  expect(
    await dialog.evaluate(
      (d) =>
        d.scrollWidth <= d.clientWidth &&
        d.getBoundingClientRect().right <= innerWidth,
    ),
  ).toBeTruthy();
  const other = await page.context().newPage();
  await other.goto("/administrator");
  await other.getByRole("button", { name: "Каталог и остатки" }).click();
  await other
    .getByRole("button", { name: "Поставить первым на витрине: " + second })
    .click();
  const stale = other.getByRole("dialog");
  await expect(stale.getByRole("listitem")).toHaveCount(1);
  await save.click();
  await expect(button("Закреплено на месте 1: " + first)).toBeVisible();
  await stale.getByRole("button", { name: "Сохранить порядок" }).click();
  await expect(stale.getByRole("alert")).toContainText("Порядок уже изменён");
  await stale
    .getByRole("button", { name: "Сбросить правки и обновить" })
    .click();
  await expect(stale.getByRole("listitem").first()).toContainText(first);
  await other.close();
  const shop = await page.context().newPage();
  await shop.goto("/?kind=tyre&q=Browser+filter+tyre");
  const cards = shop.locator(".product");
  await expect(cards.first()).toContainText(first);
  await expect(cards.nth(1)).toContainText(second);
  await shop.getByLabel("Сортировка").selectOption("low");
  await expect(cards.first()).toContainText("Browser filter tyre 00");
  await shop.close();
  await button("Порядок витрины").click();
  await expect(rows.first()).toContainText(first);
  await button("Открепить: " + first).click();
  await button("Открепить: " + second).click();
  await save.click();
  await expect(button("Поставить первым на витрине: " + first)).toBeVisible();
});
