const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

for (const [kind, label, checkout] of [
  ["tyre", "Шины", true],
  ["wheel", "Диски", false],
  ["battery", "АКБ", false],
]) {
  test(`choosing ${kind} from a scrolled catalog keeps its results in view`, async ({
    page,
    request,
  }) => {
    const html = await (await request.get("/")).text();
    const snapshot = JSON.parse(
      html.match(
        /<script id="page-data" type="application\/json">([\s\S]*?)<\/script>/,
      )[1],
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.route("**/api/products/**", (route) =>
      route.fulfill({ json: { options: {}, diameters: [], sizes: [] } }),
    );
    await page.route("**/api/products?**", (route) => {
      const selectedKind = new URL(route.request().url()).searchParams.get(
        "kind",
      );
      const items = selectedKind
        ? snapshot.products
            .filter((product) => product.details.kind === selectedKind)
            .slice(0, 2)
        : snapshot.products;
      return route.fulfill({ json: { items, total: items.length } });
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(
      page.locator(".product .add-button:enabled").first(),
    ).toBeVisible();
    const category = page
      .getByRole("complementary", { name: "Категории каталога" })
      .getByRole("link", { name: label, exact: true });
    const toolbar = page.locator(".catalog-toolbar");
    if (checkout) {
      await page.getByRole("link", { name: "К оформлению →" }).click();
      await expect(page).toHaveURL(/#checkout$/);
    } else {
      await page.evaluate(() =>
        window.scrollTo({ top: 2000, behavior: "instant" }),
      );
      await expect(toolbar).not.toBeInViewport();
    }

    // Use the sticky sidebar without Playwright scrolling it into view first.
    await category.evaluate((link) => link.click());
    await expect(page).toHaveURL(new RegExp(`[?]kind=${kind}#catalog$`));
    await expect(page.locator(".product")).toHaveCount(2);
    if (kind === "battery")
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        /\/catalog\/batteries\/$/,
      );
    await expect(toolbar).toBeInViewport();
    await expect(page.locator("#checkout")).not.toBeInViewport();
  });
}
