import type { PageSettings } from "./page-settings";
import { materialText } from "./material-html";
import { mediaURL } from "./media-url";
import type { CatalogDetails } from "./catalog-details";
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
export const catalogPages = {
  "": {
    heading: "Грузовые шины и диски в Иркутске",
    description:
      "Каталог грузовых шин и дисков Sveshnikov Tyres. Подбор по размеру, самовывоз в Иркутске и доставка по России.",
  },
  tyre: {
    heading: "Грузовые шины",
    description:
      "Грузовые шины в Иркутске. Подберите шины по диаметру, ширине и профилю. Самовывоз со склада и доставка по России.",
  },
  wheel: {
    heading: "Диски для грузовых автомобилей",
    description:
      "Грузовые диски в Иркутске. Подберите диски по диаметру, ширине и крепёжным параметрам. Самовывоз со склада и доставка по России.",
  },
};
export function categoryPath(kind = "", page = 1) {
  const base =
    kind === "tyre"
      ? "/catalog/tires/"
      : kind === "wheel"
        ? "/catalog/wheels/"
        : "/catalog/";
  return page > 1 ? `${base}page/${page}/` : kind ? base : "/";
}
export function routeFilters(path: string): Record<string, string> {
  const kind = path.includes("/tires/")
    ? "tyre"
    : path.includes("/wheels/")
      ? "wheel"
      : "";
  const page = /\/page\/(\d+)\//.exec(path)?.[1];
  return { ...(kind ? { kind } : {}), ...(page ? { page } : {}) };
}
export function isStore(path: string) {
  return (
    path === "/" ||
    path === "/cart/" ||
    /^\/products\/[0-9a-f-]{36}\/?$/i.test(path) ||
    /^\/catalog\/(?:tires\/|wheels\/)?(?:page\/[1-9]\d*\/)?$/.test(path)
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
