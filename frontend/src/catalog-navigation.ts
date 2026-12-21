import {
  catalogMeta,
  categoryPath,
  pageTitle,
  routeFilters,
} from "./page-data";
import { useEffect, useState } from "react";
import {
  batteryStorefrontFields,
  characteristicKeys,
  filterKeys,
  type FilterValues,
} from "./catalog-filters";
import {
  cleanStorefrontFilters,
  selectionKeys,
  storefrontAPIParams,
} from "./storefront-selection-state";
const keys = new Set([
  ...selectionKeys,
  ...characteristicKeys,
  ...filterKeys,
  "q",
  "kind",
  "sort",
  "direction",
  "page",
]);
const batteryKeys = new Set(batteryStorefrontFields.map(([key]) => key));
function read(defaults: FilterValues = {}): FilterValues {
  const values = Object.fromEntries(
    [...new URLSearchParams(location.search)].filter(
      ([key, value]) => keys.has(key) && value !== "",
    ),
  );
  return cleanStorefrontFilters({
    ...defaults,
    ...values,
    ...(defaults.kind ? { kind: defaults.kind } : {}),
  });
}
export function storefrontQuery(path: string) {
  return catalogRequest(cleanStorefrontFilters(routeFilters(path))).query;
}

export function useCatalogNavigation(defaults: FilterValues = {}, live = true) {
  const [values, setValues] = useState(() =>
    live ? read(defaults) : cleanStorefrontFilters(defaults),
  );
  const request = catalogRequest(values);
  useEffect(() => {
    const restore = () => setValues(read(routeFilters(location.pathname)));
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  useEffect(() => {
    if (
      !live ||
      location.pathname.startsWith("/products/") ||
      location.pathname === "/cart/"
    )
      return;
    const url = new URL(location.href);
    const { kind: routeKind } = routeFilters(url.pathname);
    for (const key of [...url.searchParams.keys()]) {
      if (
        (key === "kind" && routeKind) ||
        ((values.kind === "battery" || batteryKeys.has(key)) &&
          keys.has(key) &&
          !Object.hasOwn(values, key))
      )
        url.searchParams.delete(key);
    }
    if (url.href !== location.href)
      history.replaceState(history.state, "", url);
    const filtered = Object.keys(values).some(
      (k) =>
        !["kind", "page"].includes(k) &&
        values[k] &&
        !(k === "in_stock" && values[k] === "true"),
    );
    let tag = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (filtered) {
      if (!tag) {
        tag = document.createElement("meta");
        tag.name = "robots";
        document.head.append(tag);
      }
      tag.content = "noindex,follow";
    } else if (
      tag?.content === "noindex,follow" &&
      location.pathname !== "/cart/"
    )
      tag.remove();
    const page = filtered ? 1 : request.page;
    const meta = catalogMeta(values.kind, page);
    document.title = pageTitle(meta.title);
    const description = document.querySelector<HTMLMetaElement>(
      'meta[name="description"]',
    );
    if (description) description.content = meta.description;
    const link = document.querySelector<HTMLLinkElement>(
      'link[rel="canonical"]',
    );
    if (link) {
      const origin = new URL(link.href).origin;
      link.href = new URL(categoryPath(values.kind, page), origin).href;
    }
  }, [values, live, request.page]);
  function navigate(next: FilterValues, page = 1) {
    const cleaned = cleanStorefrontFilters(next);
    const battery = cleaned.kind === "battery";
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(cleaned))
      if (
        key !== "page" &&
        !(battery && key === "kind") &&
        value &&
        !(key === "in_stock" && value === "true")
      )
        params.set(key, value);
    if (page > 1) params.set("page", String(page));
    const query = params.toString();
    const path = battery ? categoryPath(cleaned.kind) : "/";
    history.pushState(null, "", `${path}${query ? `?${query}` : ""}#catalog`);
    setValues(read(routeFilters(path)));
  }
  return { values, navigate, ...request };
}

function catalogRequest(values: FilterValues) {
  const rawPage = Number(values.page || 1);
  const page =
    Number.isInteger(rawPage) && rawPage > 0 && rawPage <= 4167 ? rawPage : 1;
  const params = storefrontAPIParams(values);
  params.delete("page");
  params.set("limit", "24");
  params.set("offset", String((page - 1) * 24));
  return { page, query: params.toString() };
}
