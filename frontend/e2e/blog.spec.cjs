const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);
const materials = [
  {
    slug: "news",
    title: "Новые поступления",
    body: '<p>Обновление <a href="/">каталога</a></p><p></p><p><a href="tel:+70000000000">Позвонить</a></p>',
    settings: { tags: ["Новость", "Зима"] },
  },
  { slug: "old", title: "Как выбрать размер", body: "<p>Старая статья</p>" },
];

test.beforeEach(async ({ page }) => {
  await page.route("**/api/products/snapshot", (route) =>
    route.fulfill({ json: { materials } }),
  );
});

test("article links and phone numbers stand out in both themes", async ({
  page,
}) => {
  await page.goto("/blog/news/");
  const prose = page.locator(".blog-article .material-prose");
  await expect(prose.locator("p:empty")).toBeVisible();
  const links = prose.getByRole("link");
  await expect(links).toHaveCount(2);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    const textColor = await prose.evaluate(
      (node) => getComputedStyle(node).color,
    );
    for (const link of await links.all()) {
      const color = () => link.evaluate((node) => getComputedStyle(node).color);
      await expect(link).toHaveCSS("text-decoration-line", "underline");
      const base = await color();
      expect(base).not.toBe(textColor);
      await link.hover();
      const hover = await color();
      expect(hover).not.toBe(base);
      await page.mouse.down();
      expect(await color()).not.toBe(hover);
      await page.mouse.move(0, 0);
      await page.mouse.up();
    }
  }
});

test("blog shows published tags and remembers the layout across article navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto("/blog/");
  const feed = page.locator(".blog-feed");
  const tags = feed.locator(".blog-tags > span");
  await expect(tags).toHaveText(["Новость", "Зима", "Блог"]);
  const modes = page.getByRole("group", { name: "Вид блога" });
  const list = modes.getByRole("button", { name: "Список" });
  const grid = modes.getByRole("button", { name: "Плитка" });
  const columns = () =>
    feed.evaluate(
      (node) => getComputedStyle(node).gridTemplateColumns.split(" ").length,
    );
  await expect(grid).toHaveAttribute("aria-pressed", "true");
  expect(await columns()).toBe(2);
  await list.click();
  expect(await columns()).toBe(1);
  await feed.getByRole("link", { name: "Новые поступления" }).click();
  await expect(page.locator(".blog-tags > span")).toHaveText([
    "Новость",
    "Зима",
  ]);
  await page.getByRole("link", { name: /Все статьи/ }).click();
  await expect(list).toHaveAttribute("aria-pressed", "true");
  expect(await columns()).toBe(1);
  await grid.click();
  expect(await columns()).toBe(2);
  await page.reload();
  await expect(grid).toHaveAttribute("aria-pressed", "true");
});

test("the blog layout can still change on a small screen without storage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new Error("unavailable");
      },
    }),
  );
  await page.goto("/blog/");
  for (const name of ["Список", "Плитка"]) {
    const button = page.getByRole("button", { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});
