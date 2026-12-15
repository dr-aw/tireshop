const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

const button = (page, name) => page.getByRole("button", { name, exact: true });
async function newArticle(page, upload, role = "admin") {
  await page.route("**/api/admin/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes("materials/photos")) return upload(route, path);
    const json = path.endsWith("/session")
      ? { username: "tester", role }
      : path.endsWith("/materials")
        ? []
        : { items: [] };
    return route.fulfill({ json });
  });
  await page.goto("/administrator");
  await button(page, "Материалы").click();
  await button(page, "Новая статья").click();
  const editor = page.getByRole("textbox", { name: "Описание", exact: true });
  await editor.click();
  return editor;
}

async function paste(editor, text, html = "") {
  await editor.evaluate(
    (node, { text, html }) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      if (html) data.setData("text/html", html);
      node.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { text, html },
  );
}

test("long strings scroll within the visual and source editors", async ({
  page,
}) => {
  const editor = await newArticle(page);
  await editor.fill("R".repeat(700));
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    for (const element of [
      editor,
      page.getByRole("textbox", { name: "Исходный HTML" }),
    ]) {
      expect(
        await element.evaluate((node) => {
          node.scrollLeft = 80;
          return (
            node.scrollLeft > 0 &&
            document.documentElement.scrollWidth <= innerWidth
          );
        }),
      ).toBe(true);
      await button(page, "Исходный HTML").click();
    }
  }
});

test("table commands and tab-separated clipboard data", async ({ page }) => {
  const editor = await newArticle(page);
  await button(page, "Вставить таблицу").click();
  await expect(editor.locator("th")).toHaveCount(3);
  await expect(
    button(page, "Строка ниже").locator('svg[aria-hidden="true"]'),
  ).toHaveCount(1);
  await expect(
    button(page, "Удалить столбец").locator('svg[aria-hidden="true"]'),
  ).toHaveCount(1);
  await expect(button(page, "Объединить ячейки")).toBeDisabled();
  await expect(button(page, "Разделить ячейку")).toBeDisabled();
  await button(page, "Строка ниже").click();
  await button(page, "Столбец справа").click();
  await expect(editor.locator("tr")).toHaveCount(4);
  await expect(editor.locator("tr").first().locator("th")).toHaveCount(4);
  await button(page, "Удалить таблицу").click();
  await expect(editor.locator("table")).toHaveCount(0);
  await paste(editor, "Размер\tЦена\r\n<Шина>\t120\r\n");
  await expect(editor.locator("td")).toHaveText([
    "Размер",
    "Цена",
    "<Шина>",
    "120",
  ]);
  await editor.locator("td").first().click();
  await paste(editor, "A\tB\nC\tD");
  await expect(editor.locator("td")).toHaveText(["A", "B", "C", "D"]);
  await expect(editor.locator("table")).toHaveCount(1);
  const cells = editor.locator("td");
  await cells.nth(0).dragTo(cells.nth(1));
  await button(page, "Объединить ячейки").click();
  await expect(cells.first()).toHaveAttribute("colspan", "2");
  await button(page, "Разделить ячейку").click();
  await expect(cells).toHaveCount(4);
});

test("aligned PDF text becomes a table, ambiguous text stays prose", async ({
  page,
}) => {
  const editor = await newArticle(page);
  await paste(editor, "Строка  с пробелами\nОбычный текст");
  await expect(editor.locator("table")).toHaveCount(0);
  await paste(editor, "Размер шины   Цена\nR16    12 500");
  await expect(editor.locator("td")).toHaveText([
    "Размер шины",
    "Цена",
    "R16",
    "12 500",
  ]);
});

test("office HTML retains merged cells and drops formatting, including in preview", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const editor = await newArticle(page);
  await paste(
    editor,
    "Шины\nРазмер\tЦена\tОстаток",
    '<!--StartFragment--><table class="MsoTableGrid" style="width:600pt"><colgroup><col width="500"></colgroup><tr><th colspan="3" style="text-align:center"><p class="MsoNormal">Шины</p></th></tr><tr><td>Размер</td><td>Цена</td><td>Остаток</td></tr></table><!--EndFragment-->',
  );
  await expect(editor.locator("th")).toHaveAttribute("colspan", "3");
  await button(page, "Исходный HTML").click();
  const html = await page
    .getByRole("textbox", { name: "Исходный HTML" })
    .inputValue();
  expect(html).toContain('<th colspan="3">');
  expect(html).not.toMatch(/style=|class=|colgroup|width=|align=/);
  await button(page, "Исходный HTML").click();
  await button(page, "Предпросмотр").click();
  const preview = page.frameLocator(".material-preview");
  await expect(preview.locator("th")).toHaveAttribute("colspan", "3");
  await expect(preview.locator("td")).toHaveText(["Размер", "Цена", "Остаток"]);
  expect(
    await preview
      .locator(".material-table-scroll")
      .evaluate(
        (el) =>
          el.clientWidth < el.scrollWidth &&
          document.documentElement.scrollWidth <= innerWidth,
      ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await editor.locator("th").click();
  await button(page, "Разделить ячейку").click();
  await expect(editor.locator("th")).toHaveCount(3);
});

test("material images resume a job and keep the relative path in HTML", async ({
  page,
}) => {
  const url = "/media/v4/materials/" + "a".repeat(64) + "/body-v1.webp";
  let posts = 0,
    polls = 0;
  const file = {
    name: "Шина.png",
    mimeType: "image/png",
    buffer: Buffer.from("synthetic"),
  };
  await page.route("https://cdn.gruztyres38.ru/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="3"/>',
    }),
  );
  const editor = await newArticle(page, (route, path) => {
    const request = route.request();
    if (path.endsWith("/photos")) {
      posts++;
      expect(request.method()).toBe("POST");
      expect(request.headers()["x-photo-name"]).toBe(
        encodeURIComponent(file.name),
      );
      expect(request.postDataBuffer()).toEqual(file.buffer);
      return route.fulfill({
        status: 202,
        json: { id: "job", status: "pending" },
      });
    }
    expect(path).toBe("/api/admin/materials/photos/status/job");
    if (++polls === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { status: "ready", url } });
  });
  await button(page, "Изображение").click();
  await page.getByLabel("Файл изображения").setInputFiles(file);
  await page.getByLabel("Описание изображения").fill("Колесо");
  await button(page, "Загрузить и вставить").click();
  await expect(page.getByRole("alert")).toContainText("503");
  await expect(editor.locator("img")).toHaveCount(0);
  await button(page, "Проверить обработку").click();
  await expect(editor.getByRole("img", { name: "Колесо" })).toHaveAttribute(
    "src",
    "https://cdn.gruztyres38.ru" + url,
  );
  expect(posts).toBe(1);
  await button(page, "Исходный HTML").click();
  expect(
    await page.getByRole("textbox", { name: "Исходный HTML" }).inputValue(),
  ).toContain('src="' + url + '"');
});

test("operator can insert a link but cannot upload public files", async ({
  page,
}) => {
  await newArticle(page, undefined, "operator");
  await button(page, "Изображение").click();
  await expect(page.getByRole("dialog").getByLabel("Адрес")).toBeVisible();
  await expect(page.locator("input[type=file]")).toHaveCount(0);
});
