import { getHeaderPhone } from "../src/page-settings";
import { articleSummary } from "../src/blog-article";
import { renderToString } from "react-dom/server";
import { App } from "../src/store";
import { materialText } from "../src/material-html";
import { Information } from "../src/information";
import { emptyDetails } from "../src/catalog-details";
import { catalogKind, catalogKinds } from "../src/catalog-kinds";
import {
  catalogMeta,
  pageTitle,
  categoryPath,
  jsonScript,
  productSchema,
  type PublishedMaterial,
  type PageData,
  type Product,
} from "../src/page-data";
import { mkdir, readFile, writeFile, rm, rename } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const release = (await readFile(resolve(root, "../VERSION"), "utf8")).trim();
const outputRoot = process.env.SSG_BUILD_ROOT || root;
const target = resolve(outputRoot, "dist-next");
const origin = process.env.SITE_ORIGIN || "http://localhost:5173";
const url = new URL(origin);
if (url.pathname !== "/" || !["http:", "https:"].includes(url.protocol))
  throw Error("SITE_ORIGIN must be an HTTP(S) origin");
const api = process.env.SSG_CATALOG_URL;
const file = process.env.SSG_SNAPSHOT_FILE;
if (api && file) throw Error("Choose only one snapshot source");
if (process.env.RENDER && (!api || !process.env.SITE_ORIGIN))
  throw Error("Render requires SSG_CATALOG_URL and SITE_ORIGIN");
async function snapshot() {
  if (file) return JSON.parse(await readFile(file, "utf8"));
  if (api) {
    const response = await fetch(api, {
      signal: AbortSignal.timeout(20000),
      redirect: "error",
    });
    if (!response.ok) throw Error(`Snapshot HTTP ${response.status}`);
    const reader = response.body!.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 32 * 1024 * 1024) {
        await reader.cancel();
        throw Error("Snapshot exceeds 32 MiB");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  }
  const items = Array.from(
    { length: Number(process.env.SSG_FIXTURE_COUNT || 30) },
    (_, i) => {
      const kind = catalogKinds[i % catalogKinds.length].kind;
      return {
        id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        name: `Синтетический ${{ tyre: "товар", wheel: "диск", battery: "аккумулятор" }[kind]} ${i + 1}`,
        unit_price_rub: 10000 + i,
        stock: i % 5,
        available: true,
        unit_label: "шт.",
        details: {
          ...emptyDetails(kind),
          sku: `DEMO-${i + 1}`,
          ...(i === 0 ? { size: "385/65R22.5", rim_diameter: 22.5 } : {}),
          ...(kind === "battery"
            ? {
                brand: "Demo Battery",
                capacity_ah: 95,
                polarity: "Обратная",
                case_size: "L5",
              }
            : {}),
          description: "Синтетические данные для проверки сборки.",
        },
        images: [],
      };
    },
  );
  return {
    schema_version: 1,
    version: createHash("sha256").update(JSON.stringify(items)).digest("hex"),
    generated_at: "2026-01-01T00:00:00Z",
    items,
  };
}
const snap = await snapshot();
if (
  snap.schema_version !== 1 ||
  !/^[a-f0-9]{64}$/.test(snap.version) ||
  !Number.isFinite(Date.parse(snap.generated_at)) ||
  !Array.isArray(snap.items) ||
  snap.items.length > 10000 ||
  (!snap.items.length && process.env.SSG_ALLOW_EMPTY !== "true")
)
  throw Error("Invalid/empty snapshot");
const ids = new Set();
for (const p of snap.items) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      p.id,
    ) ||
    ids.has(p.id) ||
    typeof p.name !== "string" ||
    !p.name.trim() ||
    !p.available ||
    !Number.isSafeInteger(p.unit_price_rub) ||
    p.unit_price_rub < 0 ||
    !Number.isSafeInteger(p.stock) ||
    p.stock < 0 ||
    !catalogKind(p.details?.kind) ||
    p.details.location ||
    p.details.review_notes ||
    !Array.isArray(p.images)
  )
    throw Error("Invalid public product");
  for (const image of p.images) {
    const u = new URL(image.url, origin);
    if (!["https:", "http:"].includes(u.protocol))
      throw Error("Invalid image URL");
  }
  ids.add(p.id);
}
const materials: PublishedMaterial[] = snap.materials ?? [];
const seenSlugs = new Set<string>();
for (const m of materials) {
  if (
    typeof m.slug !== "string" ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(m.slug) ||
    seenSlugs.has(m.slug) ||
    typeof m.title !== "string" ||
    typeof m.body !== "string"
  )
    throw Error("Invalid material");
  seenSlugs.add(m.slug);
}
const headerPhone = getHeaderPhone(materials);
type Templates = { store: string; info: string };
type BuildState = {
  release?: string;
  schema_version: number;
  build_inputs: string;
  origin: string;
  media: string;
  templates: Templates;
  fingerprints: Record<string, string>;
};
const code =
  process.env.STOREFRONT_CODE ||
  process.env.GITHUB_SHA ||
  process.env.RENDER_GIT_COMMIT ||
  "local";
const buildInputs = process.env.STOREFRONT_INPUTS || code;
const media = process.env.VITE_MEDIA_BASE_URL || "";
const previousState: BuildState | undefined = process.env
  .SSG_PREVIOUS_PUBLICATION
  ? JSON.parse(await readFile(process.env.SSG_PREVIOUS_PUBLICATION, "utf8"))
  : undefined;
const incremental =
  previousState?.schema_version === 2 &&
  previousState.release === release &&
  previousState.build_inputs === buildInputs &&
  previousState.origin === origin &&
  previousState.media === media &&
  previousState.templates &&
  previousState.fingerprints;
const fingerprints: Record<string, string> = {};
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
let templates: Templates;
if (incremental && previousState) {
  templates = previousState.templates;
} else {
  const build = spawnSync(
    "bun",
    ["run", "--bun", "vite", "build", root, "--outDir", target],
    {
      stdio: "inherit",
    },
  );
  if (build.status !== 0) throw Error("Vite build failed");
  templates = {
    store: await readFile(resolve(target, "index.html"), "utf8"),
    info: await readFile(resolve(target, "information.html"), "utf8"),
  };
}
function changed(key: string, input: string) {
  fingerprints[key] = createHash("sha256").update(input).digest("hex");
  return !incremental || previousState?.fingerprints[key] !== fingerprints[key];
}
const urls: string[] = [];
const metrikaScript = `<!-- Yandex.Metrika counter -->
<script type="text/javascript">
    (function(m,e,t,r,i,k,a){
        m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};
        m[i].l=1*new Date();
        for (var j = 0; j < document.scripts.length; j++) {if (document.scripts[j].src === r) { return; }}
        k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)
    })(window, document,'script','https://mc.yandex.ru/metrika/tag.js?id=115067659', 'ym');

    ym(115067659, 'init', {ssr:true, webvisor:true, clickmap:true, ecommerce:"dataLayer", referrer: document.referrer, url: location.href, accurateTrackBounce:true, trackLinks:true});
</script>
<!-- /Yandex.Metrika counter -->`;
const metrikaFallback = `<noscript><div><img src="https://mc.yandex.ru/watch/115067659" style="position:absolute; left:-9999px;" alt="" /></div></noscript>`;
const escape = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
async function page(
  input: PageData,
  title: string,
  description: string,
  info = false,
  noindex = false,
) {
  const data = { ...input, headerPhone };
  const dest =
    data.path === "/404.html"
      ? "404.html"
      : data.path === "/"
        ? "index.html"
        : data.path.startsWith("/products/")
          ? data.path.slice(1) + ".html"
          : data.path.slice(1) + "index.html";
  const canonical = new URL(data.path, origin).href;
  if (
    !noindex &&
    !(data.path.startsWith("/products/") && data.products[0].stock === 0)
  )
    urls.push(canonical);
  if (!changed(dest, JSON.stringify([data, title, description, noindex])))
    return;
  const markup = renderToString(
    info ? (
      <Information
        path={data.path}
        headerPhone={data.headerPhone}
        materials={data.materials}
      />
    ) : (
      <App data={data} />
    ),
  );

  const html = templates[info ? "info" : "store"]
    .replace(
      /<title>.*?<\/title>/,
      () => `<title>${escape(pageTitle(title))}</title>`,
    )
    .replace(
      '<div id="root"></div>',
      () =>
        `<div id="root">${markup}</div><script id="page-data" type="application/json">${jsonScript(data)}</script>`,
    )
    .replace(
      "</head>",
      () =>
        `<meta name="description" content="${escape(description)}"><link rel="canonical" href="${escape(canonical)}">${noindex ? '<meta name="robots" content="noindex,follow">' : ""}${data.path.startsWith("/products/") ? `<script id="product-schema" type="application/ld+json">${jsonScript(productSchema(data.products[0], origin))}</script>` : ""}\n${metrikaScript}\n</head>`,
    )
    .replace("</body>", () => `${metrikaFallback}\n</body>`);
  await mkdir(dirname(resolve(target, dest)), { recursive: true });
  await writeFile(resolve(target, dest), html);
}
// The snapshot already contains the public order, including manual pins.
const products: Product[] = snap.items;
for (const kind of ["", ...catalogKinds.map(({ kind }) => kind)]) {
  const items = products.filter(
    (p) => (p.stock ?? 0) > 0 && (!kind || p.details?.kind === kind),
  );
  for (let n = 1; n <= Math.max(1, Math.ceil(items.length / 24)); n++) {
    const { title, description } = catalogMeta(kind, n);
    await page(
      {
        path: categoryPath(kind, n),
        products: items.slice((n - 1) * 24, n * 24),
        total: items.length,
        generated: true,
      },
      title,
      description,
    );
  }
}
for (const p of products)
  await page(
    { path: "/products/" + p.id, products: [p], total: 1, generated: true },
    p.name,
    materialText(p.details?.description || "") || p.name,
  );
const posts = materials.filter((m) => !["about", "contacts"].includes(m.slug));
for (const m of posts)
  await page(
    {
      path: "/blog/" + m.slug + "/",
      products: [],
      total: 0,
      generated: true,
      materials: [m],
    },
    m.title,
    m.summary || m.title,
    true,
  );
for (const [path, title, description] of [
  [
    "/about/",
    "О нас",
    "Более 20 лет на рынке. Б/у шины и диски, прямые поставки из Японии.",
  ],
  [
    "/contacts/",
    "Контакты",
    "Адрес склада в Иркутске, телефоны и режим работы Sveshnikov Tyres.",
  ],
  ["/blog/", "Блог", "Материалы о шинах и дисках для грузового транспорта."],
  ["/404.html", "Страница не найдена", "Вернитесь в каталог шин и дисков."],
]) {
  const material = materials.find(
    (m) =>
      ["about", "contacts"].includes(m.slug) && path === "/" + m.slug + "/",
  );
  await page(
    {
      path,
      products: [],
      total: 0,
      generated: true,
      materials:
        path === "/blog/"
          ? posts.map((m) => ({ ...m, summary: articleSummary(m), body: "" }))
          : material
            ? [material]
            : [],
    },
    material?.title || title,
    material?.summary || description,
    true,
    path === "/404.html",
  );
}
await page(
  { path: "/cart/", products: [], total: 0, generated: true },
  "Корзина",
  "Оформление заявки на шины, диски и аккумуляторы.",
  false,
  true,
);
if (!incremental) await rm(resolve(target, "information.html"));
if (changed("sitemap.xml", JSON.stringify(urls)))
  await writeFile(
    resolve(target, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${escape(u)}</loc></url>`).join("")}</urlset>`,
  );
if (!incremental)
  await writeFile(
    resolve(target, "robots.txt"),
    `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`,
  );
await writeFile(
  resolve(target, "publication.json"),
  JSON.stringify(
    {
      schema_version: 2,
      release,
      build_inputs: buildInputs,
      snapshot: snap.version,
      generated_at: snap.generated_at,
      code,
      origin,
      media,
      templates,
      fingerprints,
      incremental: Boolean(incremental),
      pages: urls.length,
      synthetic: !api && !file,
    },
    null,
    2,
  ),
);
if (api && (await snapshot()).version !== snap.version)
  throw Error("Catalog changed during build; retry publication");
const previous = resolve(outputRoot, "dist-previous");
await rm(previous, { recursive: true, force: true });
try {
  await rename(resolve(outputRoot, "dist"), previous);
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
}
try {
  await rename(target, resolve(outputRoot, "dist"));
} catch (e) {
  await rename(previous, resolve(outputRoot, "dist"));
  throw e;
}
await rm(previous, { recursive: true, force: true });
console.log(
  `SSG: ${urls.length} indexable pages, snapshot ${snap.version.slice(0, 12)}${!api && !file ? " (synthetic)" : ""}`,
);
