import type { FilterValues } from "./catalog-filters";
import { changeStorefrontDiameter } from "./storefront-selection-state";

export function CatalogActiveFilters({
  values,
  apply,
}: {
  values: FilterValues;
  apply: (values: FilterValues) => void;
}) {
  const fields = [
    ["q", "Поиск"],
    ["diameter", "Диаметр, дюймы"],
    ["tyre_size", "Размер шины"],
    ["size", "Исходный размер"],
    ["rim_diameter", "Диаметр шины"],
    ["radius", "Прежний диаметр"],
    ["width", "Ширина диска, дюймы"],
    ["pcd", "Сверловка PCD"],
    ["wheel_offset", "Вылет ET, мм"],
    ["center_bore", "Ступица DIA, мм"],
    ["price_min", "Цена от, ₽"],
    ["price_max", "Цена до, ₽"],
  ];
  const active = fields.flatMap(([key, label]) =>
    values[key] ? [{ key, label: `${label}: ${values[key]}` }] : [],
  );
  if (values.in_stock === "true")
    active.push({ key: "in_stock", label: "Только в наличии" });
  if (!active.length) return null;

  function remove(key: string) {
    if (key === "diameter") {
      apply(changeStorefrontDiameter(values, ""));
      return;
    }
    const next = { ...values };
    if (key === "in_stock") next.in_stock = "false";
    else delete next[key];
    apply(next);
  }

  return (
    <ul className="catalog-active-filters" aria-label="Активные фильтры">
      {active.map(({ key, label }) => (
        <li key={key}>
          <button
            className="catalog-filter-chip"
            type="button"
            aria-label={`Снять фильтр «${label}»`}
            onClick={() => remove(key)}
          >
            {label} <span aria-hidden="true">×</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
