const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

test("publishes a selected workbook row and downloads both snapshots", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/administrator");
  await page.getByLabel("Логин", { exact: true }).fill("browser-admin");
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("synthetic-test-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: "Обмен XLSX" }).click();
  await page
    .locator("input[type=file]")
    .setInputFiles(process.env.EXCHANGE_TEST_BOOK);
  await page.getByRole("button", { name: "Загрузить для проверки" }).click();
  await page.getByRole("searchbox").fill("XLSX-BROWSER-01");
  await page.getByRole("checkbox", { name: /XLSX-BROWSER-01/ }).check();
  await page.getByRole("button", { name: "Проверить итоги" }).click();
  await page.getByRole("button", { name: "Подтвердить применение" }).click();
  await expect(
    page.getByRole("heading", { name: "Изменения применены" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Скачать товары в продаже" }).click();
  for (const category of ["шины", "диски"]) {
    const link = page.getByRole("link", {
      name: new RegExp("Скачать " + category),
    });
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      link.click(),
    ]);
    expect(await download.failure()).toBeNull();
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  }
});
