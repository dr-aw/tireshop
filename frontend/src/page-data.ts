import type { PageSettings } from "./page-settings";
import { materialText } from "./material-html";
import { mediaURL } from "./media-url";
import type { CatalogDetails } from "./catalog-details";
import { catalogKinds } from "./catalog-kinds";
export type Product = {
  id: string;
  name: string;
  unit_price_rub: number;
  available: boolean;
  stock?: number;
  unit_label?: string;
  details?: CatalogDetails;
  images?: { url: string }[];
};
export type PublishedMaterial = {
  settings?: PageSettings;
  published_at?: string;
  summary?: string;
  slug: string;
  title: string;
  body: string;
};
export type PageData = {
  headerPhone?: string;
  materials?: PublishedMaterial[];
  path: string;
  products: Product[];
  total: number;
  generated?: boolean;
};
const catalogPages = {
  "": {
    heading: "Новые и б/у грузовые шины и диски, аккумуляторы в Иркутске",
    description:
      "Новые и б/у грузовые шины и диски и автомобильные аккумуляторы на складе Sveshnikov Tyres в Иркутске. Подбор по характеристикам и доставка по России.",
  },
  tyre: {
    heading: "Новые и б/у грузовые шины в Иркутске",
    description:
      "Подберите б/у грузовые шины по размеру. Сравните цены, год выпуска и остаток протектора по карточкам шин. Самовывоз в Иркутске и доставка по России.",
  },
  wheel: {
    heading: "Новые и б/у грузовые диски в Иркутске",
    description:
      "Подберите новые или б/у диски для грузовика по диаметру, ширине, сверловке и вылету. В каталоге есть фото и цены. Самовывоз в Иркутске и доставка по России.",
  },
  battery: {
    heading: "Автомобильные аккумуляторы в Иркутске",
    description:
      "Подберите аккумулятор по производителю, ёмкости, полярности и типоразмеру. Сравните цены и наличие АКБ. Самовывоз в Иркутске и доставка по России.",
  },
} satisfies Record<
  "" | (typeof catalogKinds)[number]["kind"],
  { heading: string; description: string }
>;
export function catalogMeta(kind = "", page = 1) {
  const { heading, description } =
    catalogPages[
      catalogKinds.find((category) => category.kind === kind)?.kind ?? ""
    ];
  return {
    heading,
    title: page > 1 ? `${heading} — страница ${page}` : heading,
    description: page > 1 ? `${description} Страница ${page}.` : description,
  };
}
export const pageTitle = (title: string) => `${title} — Sveshnikov Tyres`;
export function categoryPath(kind = "", page = 1) {
  const category = catalogKinds.find((category) => category.kind === kind);
  const base = category ? `/catalog/${category.slug}/` : "/catalog/";
  return page > 1 ? `${base}page/${page}/` : category ? base : "/";
}
const catalogRoute = new RegExp(
  `^/catalog/(?:(${catalogKinds.map(({ slug }) => slug).join("|")})/)?(?:page/([1-9]\\d*)/)?$`,
);
export function routeFilters(path: string): Record<string, string> {
  const [, slug, page] = catalogRoute.exec(path) ?? [];
  const kind = catalogKinds.find((category) => category.slug === slug)?.kind;
  return { ...(kind ? { kind } : {}), ...(page ? { page } : {}) };
}
export function isStore(path: string) {
  return (
    path === "/" ||
    path === "/cart/" ||
    /^\/products\/[0-9a-f-]{36}\/?$/i.test(path) ||
    catalogRoute.test(path)
  );
}
export function productSchema(p: Product, origin: string) {
  const brand = p.details?.brand?.trim();
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    description: materialText(p.details?.description || "") || p.name,
    ...(brand ? { brand: { "@type": "Brand", name: brand } } : {}),
    sku: p.details?.sku || p.id,
    image: p.images?.map((i) => new URL(mediaURL(i.url), origin).href),
    offers: {
      "@type": "Offer",
      url: new URL("/products/" + p.id, origin).href,
      priceCurrency: "RUB",
      price: p.unit_price_rub,
      availability:
        "https://schema.org/" +
        (p.available && (p.stock ?? 0) > 0 ? "InStock" : "OutOfStock"),
    },
  };
}
export const jsonScript = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c");

// Only dev entry points without a static page payload need to read the snapshot.
export async function developmentMaterials(): Promise<PublishedMaterial[]> {
  try {
    const response = await fetch("/api/products/snapshot");
    if (response.ok) return (await response.json()).materials ?? [];
  } catch {
    // The local storefront can still render its defaults while the API starts.
  }
  return [];
}
