const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);
test("contact messenger links and SVGs work on mobile and desktop", async ({
  page,
}) => {
  await page.route("https://api-maps.yandex.ru/**", (r) => r.abort());
  await page.goto("/contacts/");
  const section = page.locator(".contact-messengers");
  await expect(
    section.getByRole("link", { name: "Написать в WhatsApp" }),
  ).toHaveAttribute("href", "https://wa.me/79027625164");
  await expect(
    section.getByRole("link", { name: "Написать в Telegram" }),
  ).toHaveAttribute("href", "https://t.me/marksv95");
  for (const image of await section.locator("img").all())
    await expect
      .poll(() => image.evaluate((i) => i.complete && i.naturalWidth > 0))
      .toBe(true);
  await expect(
    section.getByRole("link", { name: "Написать в MAX" }),
  ).toHaveAttribute(
    "href",
    "https://max.ru/u/f9LHodD0cOIhCr6cQVaeSQA4LhkcMxoaO7IRakvnCvEfSosUO3AtwjGvlCw",
  );
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 390, height: 900 });
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: ".tmp/contact-messengers.png" });
});

test("header keeps the full click-to-call number beside the city or above it", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const header = page.locator(".site-header");
  const phone = header.getByRole("link", { name: "+7 925 634-03-99" });
  await expect(phone).toHaveAttribute("href", "tel:+79256340399");
  const city = header.getByRole("link", { name: "Иркутск" });
  await expect(city).toHaveAttribute("href", "/contacts/");
  for (const width of [
    320, 360, 390, 640, 641, 768, 901, 960, 1061, 1131, 1280, 1440,
  ]) {
    await page.setViewportSize({ width, height: 900 });
    const a = await phone.boundingBox(),
      b = await city.boundingBox();
    if (width <= 640) expect(a.y + a.height).toBeLessThanOrEqual(b.y);
    else expect(a.y).toBe(b.y);
    expect(
      await phone
        .locator("span")
        .evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    expect(
      await header.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  }
  await expect(page.locator(".selection-note a")).toHaveCount(2);
  for (const link of await page.locator(".selection-note a").all()) {
    expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(42);
  }
});
