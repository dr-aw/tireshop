import type { FilterValues } from "./catalog-filters";
export const onSale = { visibility: "visible", in_stock: "true" };
const presets: [string, FilterValues, string][] = [
  ["В продаже", onSale, "check-circle"],
  ["Скрытые", { visibility: "hidden", in_stock: "true" }, "eye-off"],
  ["Архив", { stock_max: "0" }, "archive"],
  ["Без фото", { without_photo: "true" }, "image-off"],
  ["Все", {}, "list"],
];
export function AdminQuickFilters({
  values,
  disabled,
  apply,
}: {
  values: FilterValues;
  disabled: boolean;
  apply: (next: FilterValues) => void;
}) {
  const keys = [
    "stock_min",
    "stock_max",
    "visibility",
    "in_stock",
    "without_photo",
  ];
  return (
    <div
      className="admin-categories admin-quick"
      role="group"
      aria-label="Быстрые фильтры"
    >
      {presets.map(([label, filters, icon]) => (
        <button
          type="button"
          key={label}
          disabled={disabled}
          aria-pressed={keys.every((key) => values[key] === filters[key])}
          onClick={() => {
            const next = { ...values };
            for (const key of keys) delete next[key];
            apply({ ...next, ...filters });
          }}
        >
          <span
            aria-hidden="true"
            style={{ maskImage: "url(/icons/" + icon + ".svg)" }}
          />
          {label}
        </button>
      ))}
    </div>
  );
}
