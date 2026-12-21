import {
  cleanCategoryFilters,
  changeKind,
  batteryStorefrontFields,
  type FilterValues,
} from "./catalog-filters";
import { catalogKinds } from "./catalog-kinds";

export const selectionKeys = ["diameter", "radius", "tyre_size"];
export function changeStorefrontDiameter(
  values: FilterValues,
  diameter: string,
): FilterValues {
  const next = { ...values };
  for (const key of ["diameter", "rim_diameter", "radius", "size", "tyre_size"])
    delete next[key];
  if (values.kind === "wheel") delete next.width;
  if (diameter) next.diameter = diameter;
  return next;
}

export function cleanStorefrontFilters(values: FilterValues): FilterValues {
  const next = cleanCategoryFilters(values);
  if (!catalogKinds.some(({ kind }) => kind === values.kind)) delete next.kind;
  const sized = values.kind === "tyre" || values.kind === "wheel";
  next.in_stock = "true";
  // The shared admin cleaner still treats diameter as a wheel editor field.
  if (sized && values.diameter) next.diameter = values.diameter;
  const allowed = new Set([
    "kind",
    "q",
    "sort",
    "direction",
    "page",
    "price_min",
    "price_max",
    "in_stock",
    ...(sized ? ["diameter", "radius"] : []),
    ...(values.kind === "tyre" ? ["tyre_size", "size", "rim_diameter"] : []),
    ...(values.kind === "wheel"
      ? ["width", "pcd", "wheel_offset", "center_bore"]
      : []),
    ...(values.kind === "battery"
      ? batteryStorefrontFields.map(([key]) => key)
      : []),
  ]);
  for (const key of Object.keys(next)) if (!allowed.has(key)) delete next[key];
  for (const legacy of ["radius", "rim_diameter"]) {
    if (
      next[legacy] &&
      Number.isFinite(Number(next[legacy])) &&
      Number(next[legacy]) > 0
    ) {
      if (!next.diameter) next.diameter = String(Number(next[legacy]));
      if (Number(next.diameter) === Number(next[legacy])) delete next[legacy];
    }
  }
  if (next.diameter && Number.isFinite(Number(next.diameter)))
    next.diameter = String(Number(next.diameter));
  return next;
}
export function storefrontAPIParams(values: FilterValues): URLSearchParams {
  return new URLSearchParams(values);
}
export function changeStorefrontKind(
  values: FilterValues,
  kind: string,
): FilterValues {
  const next = changeKind(values, kind);
  for (const key of selectionKeys) delete next[key];
  return next;
}
