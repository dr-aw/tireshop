import {
  readFile,
  writeFile,
  mkdtemp,
  rm,
  readdir,
  cp,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
const temp = await mkdtemp(join(tmpdir(), "tireshop-ssg-"));
const dist = join(temp, "dist");
await cp("frontend/dist", dist, { recursive: true });
const original = await readFile(join(dist, "index.html"), "utf8");
const data = JSON.parse(
  /id="page-data" type="application\/json">(.*?)<\/script>/.exec(original)[1],
);
const product = data.products[0];
const snap = {
  schema_version: 1,
  version: "a".repeat(64),
  generated_at: "2026-01-01T00:00:00Z",
  items: [product],
};
function run(env) {
  return spawnSync("bun", ["frontend/scripts/build.tsx"], {
    env: {
      ...process.env,
      SSG_BUILD_ROOT: temp,
      STOREFRONT_INPUTS: "fixture-inputs",
      SSG_CATALOG_URL: "",
      SSG_SNAPSHOT_FILE: join(temp, "snapshot.json"),
      ...env,
    },
    stdio: "pipe",
  });
}
try {
  for (const bad of [
    { ...snap, items: [] },
    { ...snap, items: [product, product] },
    { ...snap, items: [{ ...product, available: false }] },
    {
      ...snap,
      items: [
        { ...product, details: { ...product.details, location: "private" } },
      ],
    },
  ]) {
    await writeFile(join(temp, "snapshot.json"), JSON.stringify(bad));
    assert.notEqual(run({}).status, 0);
    assert.equal(await readFile(join(dist, "index.html"), "utf8"), original);
  }
  const photographed = {
    ...product,
    id: "eeeeeeee-0000-4000-8000-000000000003",
    details: { ...product.details, brand: " Demo Tyres " },
    images: [{ url: "/media/synthetic.webp" }],
  };
  const batteries = Array.from({ length: 25 }, (_, i) => ({
    ...product,
    id: `bbbbbbbb-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    name: `Синтетический аккумулятор ${i + 1}`,
    stock: 2,
    details: { ...product.details, kind: "battery", capacity_ah: 95 },
    images: [],
  }));
  await writeFile(
    join(temp, "snapshot.json"),
    JSON.stringify({
      ...snap,
      materials: [
        {
          slug: "about",
          title: "О компании",
          body: "<p>Введение</p><ul><li>Старый тег</li></ul><p>Продолжение</p>",
        },
        {
          slug: "contacts",
          title: "Контакты склада",
          body: "<p>Текст редактора</p>",
          settings: {
            address: "Склад № 2",
            phone: "+7 999 555-01-02\n+7 999 555-01-04\n+7 999 555-01-05",
            hours: "До 19:00",
            telegram_url: "https://t.me/example",
            whatsapp_url: "",
            max_url: "",
          },
        },
        {
          slug: "synthetic-post",
          settings: { tags: ["Новость", "Обзор шин"] },
          published_at: "2026-12-08T01:00:00Z",
          summary: "Краткий анонс",
          title: "Статья",
          body: '<center><b>Обзор</b></center><table><tr><th colspan="2">Размер</th></tr><tr><td>R16</td><td>2</td></tr></table><img src="/media/v4/materials/test/body-v1.webp" alt="Шина">',
        },
      ],
      items: [{ ...product, images: [] }, photographed, ...batteries],
    }),
  );
  const mediaBase = "https://storage.googleapis.com/tireshop-test";
  const ordered = run({ VITE_MEDIA_BASE_URL: mediaBase });
  assert.equal(ordered.status, 0, ordered.stderr?.toString());
  const article = await readFile(
    join(dist, "blog/synthetic-post/index.html"),
    "utf8",
  );
  assert(article.includes("<center><b>Обзор</b></center>"));
  assert(article.includes('<div class="material-table-scroll"><table><tbody>'));
  assert.match(article, /<th [^>]*colspan="2"[^>]*>Размер<\/th>/i);
  assert(
    article.includes(
      'src="https://cdn.gruztyres38.ru/media/v4/materials/test/body-v1.webp"',
    ),
  );
  assert(
    (await readFile(join(dist, "blog/index.html"), "utf8")).includes(
      'href="/blog/synthetic-post/"',
    ),
  );
  for (const file of ["blog/index.html", "blog/synthetic-post/index.html"]) {
    const markup = await readFile(join(dist, file), "utf8");
    assert(
      markup.includes('<time dateTime="2026-12-08T01:00:00Z">') ||
        markup.includes('<time datetime="2026-12-08T01:00:00Z">'),
    );
    assert(markup.includes('class="blog-summary">Краткий анонс</p>'));
    assert(markup.includes('class="blog-news">Новость</span>'));
    assert(markup.includes("<span>Обзор шин</span>"));
  }
  const about = await readFile(join(dist, "about/index.html"), "utf8");
  assert(about.includes('<ul class="benefits"><li>Старый тег</li></ul>'));
  assert(about.includes("Продолжение</p>"));
  const contacts = await readFile(join(dist, "contacts/index.html"), "utf8");
  assert(contacts.includes('class="contact-grid"'));
  assert(contacts.includes("Склад № 2</p>"));
  assert(contacts.includes('href="tel:+79995550102"'));
  assert(contacts.includes('href="tel:+79995550105"'));
  for (const file of [
    "index.html",
    "cart/index.html",
    "about/index.html",
    "blog/synthetic-post/index.html",
    "404.html",
    "products/" + photographed.id + ".html",
  ]) {
    const html = await readFile(join(dist, file), "utf8");
    assert(html.includes('href="tel:+79995550102"'), file);
    assert(!html.includes("555-01-04"), file);
  }
  assert(contacts.includes('href="https://t.me/example"'));
  assert(!contacts.includes('class="messenger messenger-whatsapp"'));
  const catalog = await readFile(join(dist, "index.html"), "utf8");
  const initial = JSON.parse(
    /id="page-data" type="application\/json">(.*?)<\/script>/.exec(catalog)[1],
  );
  // An administrator can put a product without photos first.
  assert.deepEqual(
    initial.products.map((p) => p.id),
    [product.id, photographed.id, ...batteries.slice(0, 22).map((p) => p.id)],
  );
  assert(catalog.includes(`src="${mediaBase}/media/synthetic.webp"`));
  const batteryPath = "catalog/batteries/";
  const batteriesPage = await readFile(
    join(dist, batteryPath, "index.html"),
    "utf8",
  );
  assert.match(
    batteriesPage,
    /<h1[^>]*>Автомобильные аккумуляторы в Иркутске<\/h1>/,
  );
  assert.match(batteriesPage, /class="battery-art"/);
  assert.doesNotMatch(batteriesPage, /class="wheel-art"/);
  const batteriesPage2 = await readFile(
    join(dist, batteryPath, "page/2/index.html"),
    "utf8",
  );
  const page2 = JSON.parse(
    /id="page-data" type="application\/json">(.*?)<\/script>/.exec(
      batteriesPage2,
    )[1],
  );
  assert.equal(page2.total, 25);
  assert.deepEqual(
    page2.products.map((p) => p.id),
    [batteries[24].id],
  );
  const sitemap = await readFile(join(dist, "sitemap.xml"), "utf8");
  for (const path of [
    batteryPath,
    batteryPath + "page/2/",
    `products/${batteries[0].id}`,
  ])
    assert(sitemap.includes(`/${path}</loc>`), path);
  const productHTML = await readFile(
    `${dist}/products/${photographed.id}.html`,
    "utf8",
  );
  const schema = JSON.parse(
    /id="product-schema" type="application\/ld\+json">(.*?)<\/script>/.exec(
      productHTML,
    )[1],
  );
  assert.deepEqual(schema.brand, { "@type": "Brand", name: "Demo Tyres" });
  assert.equal(schema.image[0], mediaBase + "/media/synthetic.webp");
  const v4 = "/media/v4/TEST-1/" + "b".repeat(64) + "/";
  photographed.images = [{ url: v4 + "full.webp" }];
  await writeFile(
    join(temp, "snapshot.json"),
    JSON.stringify({
      ...snap,
      items: [photographed],
      materials: [
        {
          slug: "about",
          title: "О компании",
          body: "<p>Текст</p>",
          settings: { tags: ["Новый тег"] },
        },
        {
          slug: "contacts",
          title: "Контакты",
          body: "<h2>Телефон</h2><p>+7 999 555-01-02<br>+7 999 555-01-03</p><p>Примечание</p>",
        },
      ],
    }),
  );
  const migrated = run({ VITE_MEDIA_BASE_URL: mediaBase });
  assert.equal(migrated.status, 0, migrated.stderr?.toString());
  assert(
    (await readFile(join(dist, "about/index.html"), "utf8")).includes(
      '<ul class="benefits"><li>Новый тег</li></ul>',
    ),
  );
  const legacyContacts = await readFile(
    join(dist, "contacts/index.html"),
    "utf8",
  );
  assert(legacyContacts.includes('href="tel:+79995550103"'));
  assert.match(
    legacyContacts,
    /<header[\s\S]*?href="tel:\+79995550102"[^]*?<\/header>/,
  );
  assert(legacyContacts.includes("Примечание</p>"));
  const cdn = "https://cdn.gruztyres38.ru" + v4;
  const grid = await readFile(join(dist, "index.html"), "utf8");
  assert(grid.includes('src="' + cdn + 'catalog.webp"'));
  const detail = await readFile(
    `${dist}/products/${photographed.id}.html`,
    "utf8",
  );
  assert(detail.includes('src="' + cdn + 'full.webp"'));
  assert(detail.includes('href="' + cdn + 'full.webp"'));
  const attack = "$& </script><script>window.PWNED=true</script>";
  await writeFile(
    join(temp, "snapshot.json"),
    JSON.stringify({
      ...snap,
      items: [
        {
          ...product,
          name: attack,
          details: { ...product.details, description: attack },
        },
      ],
    }),
  );
  const built = run({});
  assert.equal(built.status, 0, built.stderr?.toString());
  const html = await readFile(`${dist}/products/${product.id}.html`, "utf8");
  assert(!html.includes(attack));
  assert(html.includes("\\u003c/script>"));
  assert(html.includes("&lt;/script&gt;"));
  const saved = JSON.parse(
    /id="page-data" type="application\/json">(.*?)<\/script>/.exec(html)[1],
  );
  assert.equal(saved.products[0].name, attack);
  const prior = join(temp, "prior.json");
  await writeFile(prior, await readFile(join(dist, "publication.json")));
  const secondProduct = {
    ...product,
    id: "00000000-0000-4000-8000-000000000123",
  };
  await writeFile(
    join(temp, "snapshot.json"),
    JSON.stringify({
      ...snap,
      items: [saved.products[0], secondProduct],
      materials: [{ slug: "test-post", title: "Статья", body: "<p>Текст</p>" }],
    }),
  );
  const partial = run({
    SSG_PREVIOUS_PUBLICATION: prior,
    STOREFRONT_CODE: "new-commit",
  });
  assert.equal(partial.status, 0, partial.stderr?.toString());
  assert.deepEqual(await readdir(join(dist, "products")), [
    secondProduct.id + ".html",
  ]);
  assert.match(
    await readFile(join(dist, "blog/test-post/index.html"), "utf8"),
    /Статья/,
  );
  assert.match(await readFile(join(dist, "sitemap.xml"), "utf8"), /test-post/);
  const marker = JSON.parse(
    await readFile(join(dist, "publication.json"), "utf8"),
  );
  assert.equal(marker.release, (await readFile("VERSION", "utf8")).trim());
  assert.equal(marker.incremental, true);
  assert.equal(marker.code, "new-commit");
  assert.equal(marker.build_inputs, "fixture-inputs");
  assert.ok(marker.fingerprints["products/" + product.id + ".html"]);
  await writeFile(prior, JSON.stringify(marker));
  await writeFile(
    join(temp, "snapshot.json"),
    JSON.stringify({
      ...snap,
      items: [{ ...secondProduct, name: "Новое имя" }],
    }),
  );
  const removal = run({ SSG_PREVIOUS_PUBLICATION: prior });
  assert.equal(removal.status, 0, removal.stderr?.toString());
  const removed = JSON.parse(
    await readFile(join(dist, "publication.json"), "utf8"),
  );
  assert.equal(removed.fingerprints["blog/test-post/index.html"], undefined);
  assert.equal(
    removed.fingerprints["products/" + product.id + ".html"],
    undefined,
  );
  assert.match(
    await readFile(join(dist, "products", secondProduct.id + ".html"), "utf8"),
    /Новое имя/,
  );
  // A change to the first phone alone must invalidate previously generated product pages.
  for (const phone of [
    "+7 999 555-33-22\n+7 999 555-44-55",
    "\n+7 999 555-44-55",
  ]) {
    await writeFile(
      join(temp, "snapshot.json"),
      JSON.stringify({
        ...snap,
        items: [saved.products[0], secondProduct],
        materials: [
          {
            slug: "contacts",
            title: "Контакты",
            body: "",
            settings: { phone },
          },
        ],
      }),
    );
    const changed = run({ SSG_PREVIOUS_PUBLICATION: prior });
    assert.equal(changed.status, 0, changed.stderr?.toString());
    const productPage = await readFile(
      join(dist, "products", product.id + ".html"),
      "utf8",
    );
    if (phone.startsWith("+"))
      assert(productPage.includes('href="tel:+79995553322"'));
    else assert(!productPage.includes('href="tel:'));
    assert(!productPage.includes("555-44-55"));
  }
  for (const incompatible of [
    { ...marker, schema_version: 1 },
    { ...marker, release: "old" },
    { ...marker, build_inputs: "older-inputs" },
  ]) {
    await writeFile(prior, JSON.stringify(incompatible));
    const full = run({ SSG_PREVIOUS_PUBLICATION: prior });
    assert.equal(full.status, 0, full.stderr?.toString());
    assert.equal(
      JSON.parse(await readFile(join(dist, "publication.json"), "utf8"))
        .incremental,
      false,
    );
  }
  await writeFile(prior, '{"pending":true}');
  const repair = run({ SSG_PREVIOUS_PUBLICATION: prior });
  assert.equal(repair.status, 0, repair.stderr?.toString());
  assert.equal(
    JSON.parse(await readFile(join(dist, "publication.json"), "utf8"))
      .incremental,
    false,
  );
  console.log(
    "PASS: invalid snapshots preserve dist; HTML and JSON escape script input",
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
