const { test, expect } = require(process.env.PLAYWRIGHT_TEST_MODULE);

const productId = "00000000-0000-4000-8000-000000000001";
const product = {
  id: productId,
  name: "Шина",
  unit_price_rub: 120,
  stock: 2,
  available: true,
  version: 10,
};
const files = [
  {
    name: "Первое фото.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from([255, 216]),
  },
  {
    name: "Второе фото.webp",
    mimeType: "image/webp",
    buffer: Buffer.from("RIFF"),
  },
];

async function openProduct(page, handler, listedProduct = product) {
  await page.route("**/api/admin/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/session"))
      return route.fulfill({ json: { username: "tester", role: "admin" } });
    if (path.endsWith("/requests"))
      return route.fulfill({ json: { items: [] } });
    if (path.endsWith("/products"))
      return route.fulfill({ json: { items: [listedProduct], total: 1 } });
    return handler(route, path);
  });
  await page.goto("/administrator");
  await page.getByRole("button", { name: "Каталог и остатки" }).click();
  await page.getByRole("button", { name: "Изменить" }).click();
}

test("uploads in selection order and resumes polling without posting again", async ({
  page,
}) => {
  await page.route("**/media/photo-*.webp", (route) => {
    const wide = route.request().url().includes("photo-1");
    return route.fulfill({
      contentType: "image/svg+xml",
      body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        (wide ? 160 : 80) +
        '" height="' +
        (wide ? 80 : 160) +
        '"/>',
    });
  });
  const posted = [];
  let firstPoll = true;
  let saved;
  await openProduct(page, async (route, path) => {
    const request = route.request();
    expect(request.headers()["x-admin-request"]).toBe("1");
    if (path.endsWith("/photos")) {
      expect(request.method()).toBe("POST");
      const file = files[posted.length];
      expect(request.headers()["content-type"]).toBe(file.mimeType);
      expect(request.headers()["x-photo-name"]).toBe(
        encodeURIComponent(file.name),
      );
      expect(request.postDataBuffer()).toEqual(file.buffer);
      posted.push(file.name);
      return route.fulfill({
        status: 202,
        json: { id: String(posted.length), status: "pending" },
      });
    }
    if (request.method() === "PUT") {
      saved = request.postDataJSON();
      return route.fulfill({ json: saved });
    }
    const id = path.split("/").pop();
    if (id === "1" && firstPoll) {
      firstPoll = false;
      return route.fulfill({ status: 503, json: {} });
    }
    if (id === "1") expect(posted).toHaveLength(1);
    const photos = posted.map((_, i) => ({
      id: String(i + 1),
      url: `/media/photo-${i + 1}.webp`,
    }));
    return route.fulfill({
      json: { id, status: "ready", version: 10 + Number(id), photos },
    });
  });
  await page.getByLabel("Название").fill("Изменённое название");
  await expect(
    page.getByText("Сохраните изменения товара перед загрузкой фотографий."),
  ).toBeVisible();
  await expect(page.locator("input[type=file]")).toHaveCount(0);
  await page.getByRole("button", { name: "Закрыть" }).click();
  await page.getByRole("button", { name: "Изменить" }).click();
  await page.locator("input[type=file]").setInputFiles(files);
  await page.getByRole("button", { name: "Загрузить фотографии" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Не удалось получить статус от catalog. Запрос не выполнен (HTTP 503) Нажмите «Проверить обработку».",
  );
  await expect(
    page.getByRole("button", { name: "Сохранить товар" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Проверить обработку" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Фотографии добавлены" }),
  ).toBeVisible();
  expect(posted).toEqual(files.map((file) => file.name));
  const frames = page.locator(".admin-photo-frame");
  await expect(frames).toHaveCount(2);
  await frames.first().scrollIntoViewIfNeeded();
  const first = await frames.first().boundingBox();
  const second = await frames.last().boundingBox();
  expect(first.width).toBeCloseTo(first.height, 0);
  expect(second.width).toBeCloseTo(first.width, 0);
  const card = frames.last().locator("..");
  const before = await card.boundingBox();
  await page.mouse.move(second.x + 20, second.y + 20);
  await page.mouse.down();
  await page.mouse.move(first.x + 20, first.y + 20, { steps: 8 });
  const lifted = await card.boundingBox();
  expect(lifted.width).toBe(before.width);
  expect(lifted.height).toBe(before.height);
  await page.mouse.up();
  await expect(frames.first().locator("img")).toHaveAttribute("src", /photo-2/);
  await page.getByRole("button", { name: "Сохранить товар" }).click();
  await expect.poll(() => saved?.version).toBe(12);
  expect(saved.photo_order).toEqual(["2", "1"]);
});

test("requires fresh product data after a concurrent change", async ({
  page,
}) => {
  await openProduct(page, (route, path) =>
    path.endsWith("/photos")
      ? route.fulfill({ status: 202, json: { id: "1", status: "pending" } })
      : route.fulfill({
          json: { id: "1", status: "ready", version: 12, photos: [] },
        }),
  );
  await page.locator("input[type=file]").setInputFiles(files);
  await page.getByRole("button", { name: "Загрузить фотографии" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Версия товара изменилась",
  );
  await expect(
    page.getByRole("button", { name: "Сохранить товар" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Обновить данные товара" }).click();
  await expect(
    page.getByRole("heading", { name: "Редактирование товара" }),
  ).toHaveCount(0);
});

test("creates a product before uploading its selected photo", async ({
  page,
}) => {
  const writes = [];
  let saved;
  await page.route("**/api/admin/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/session"))
      return route.fulfill({ json: { username: "tester", role: "admin" } });
    if (path.endsWith("/products") && req.method() === "POST") {
      writes.push("product");
      saved = { ...req.postDataJSON(), version: 1 };
      return route.fulfill({ status: 201, json: saved });
    }
    if (saved && path.endsWith(`/${saved.id}/photos`)) {
      writes.push("photo");
      return route.fulfill({
        status: 202,
        json: { id: "job", status: "pending" },
      });
    }
    if (path.endsWith("/photos/job"))
      return route.fulfill({
        json: {
          status: "ready",
          version: 2,
          photos: [{ id: "photo", url: "/media/product.webp" }],
        },
      });
    return route.fulfill({ json: { items: [], total: 0 } });
  });
  await page.goto("/administrator");
  await page.getByRole("button", { name: "Каталог и остатки" }).click();
  await page.getByRole("button", { name: "Добавить товар" }).click();
  await page.getByLabel("Название", { exact: true }).fill("Диск");
  await expect(page.getByText(/Чтобы опубликовать товар/)).toBeVisible();
  await page.getByLabel("Текущий остаток, шт.").fill("1");
  await page.locator("input[type=file]").setInputFiles(files[0]);
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "Сохранить товар" }).click();
  await expect(page.getByText("Фотографии добавлены · 1")).toBeVisible();
  expect(writes).toEqual(["product", "photo"]);
});

test("marks and restores photos in a draft and submits the remaining order", async ({
  page,
}) => {
  await page.route("**/media/photo-*.webp", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const photos = ["1", "2", "3"].map((id) => ({
    id,
    url: `/media/photo-${id}.webp`,
  }));
  const writes = [];
  await openProduct(
    page,
    (route) => {
      expect(route.request().method()).toBe("PUT");
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: product });
    },
    { ...product, photos },
  );
  const mark = (index) =>
    page.getByRole("button", { name: `Пометить фото ${index} к удалению` });

  await mark(1).click();
  const marked = page.locator("[data-removed] .admin-photo-frame");
  await expect(marked.getByText("К удалению", { exact: true })).toBeVisible();
  await expect(marked.locator("img")).toHaveCSS("opacity", "0.45");
  await expect(page.locator(".main-photo img")).toHaveAttribute(
    "src",
    /photo-2/,
  );
  await expect(page.locator("input[type=file]")).toHaveCount(0);
  await page.getByRole("button", { name: "Отменить удаление фото 1" }).click();
  await expect(page.locator(".main-photo img")).toHaveAttribute(
    "src",
    /photo-1/,
  );
  await expect(page.locator("input[type=file]")).toBeVisible();

  await mark(2).click();
  await page.getByRole("button", { name: "Закрыть" }).click();
  await page.getByRole("button", { name: "Изменить" }).click();
  await expect(page.getByText("К удалению", { exact: true })).toHaveCount(0);

  await mark(2).click();
  await page.getByRole("button", { name: "Переместить фото 3 раньше" }).click();
  await expect(page.locator(".main-photo img")).toHaveAttribute(
    "src",
    /photo-3/,
  );
  expect(writes).toHaveLength(0);
  await page.getByRole("button", { name: "Сохранить товар" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].removed_photo_ids).toEqual(["2"]);
  expect(writes[0].photo_order).toEqual(["3", "1"]);

  await page.getByRole("button", { name: "Изменить" }).click();
  for (const index of [1, 2, 3]) await mark(index).click();
  await expect(page.locator(".main-photo")).toHaveCount(0);
  await page.getByRole("button", { name: "Сохранить товар" }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].removed_photo_ids).toEqual(["1", "2", "3"]);
  expect(writes[1].photo_order).toEqual([]);
});

test("warns on stalled processing and rechecks the same job", async ({
  page,
}) => {
  let posts = 0;
  let failed = false;
  await page.clock.install();
  await openProduct(page, (route, path) => {
    if (path.endsWith("/photos")) {
      posts++;
      return route.fulfill({
        status: 202,
        json: { id: "job", status: "pending" },
      });
    }
    expect(path).toMatch(/\/photos\/job$/);
    return route.fulfill({
      json: failed
        ? { status: "failed", error: "Не удалось обработать фотографию." }
        : { status: "pending", error: "Хранилище временно недоступно" },
    });
  });
  await page.locator("input[type=file]").setInputFiles(files[0]);
  await page.getByRole("button", { name: "Загрузить фотографии" }).click();
  await expect(
    page.getByRole("button", { name: "Проверить обработку" }),
  ).toBeDisabled();
  await page.clock.fastForward(11000);
  await expect(
    page.getByText(/Обработка задерживается.*Хранилище/),
  ).toBeVisible();
  await page.clock.fastForward(60000);
  await expect(page.getByRole("alert")).toContainText(
    "Возможно, обработчик приостановлен",
  );
  failed = true;
  await page.getByRole("button", { name: "Проверить обработку" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Не удалось обработать фотографию.",
  );
  await expect(
    page.getByRole("button", { name: "Повторить загрузку" }),
  ).toBeEnabled();
  expect(posts).toBe(1);
});
