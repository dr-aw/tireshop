import { useEffect, useState, useRef, type FormEvent } from "react";

export type FilterValues = Record<string, string>;
const brand = ["brand", "Производитель"];
const common = [
  brand,
  ["model", "Модель"],
  ["condition", "Состояние"],
  ["production_year", "Год выпуска"],
];
const tyre = [
  ["size", "Размер шины"],
  ["tyre_width", "Ширина шины"],
  ["aspect_ratio", "Профиль, %"],
  ["rim_diameter", "Посадочный диаметр, дюймы"],
  ["season", "Сезон"],
  ["load_index", "Индекс нагрузки"],
  ["speed_index", "Индекс скорости"],
];
const wheel = [
  ["diameter", "Диаметр диска, дюймы"],
  ["width", "Ширина диска, дюймы"],
  ["wheel_offset", "Вылет ET, мм"],
  ["pcd", "Сверловка PCD"],
  ["center_bore", "Ступица DIA, мм"],
  ["wheel_type", "Тип диска"],
];
const batteryFields = [
  ["capacity_ah", "Ёмкость, А·ч"],
  ["polarity", "Полярность"],
  ["case_size", "Типоразмер"],
];
export const batteryStorefrontFields = [brand, ...batteryFields];
const battery = [
  ...batteryFields,
  ["starting_current_a", "Пусковой ток, А"],
  ["country", "Страна"],
  ["battery_type", "Тип аккумулятора"],
];
const categorySpecificFields = [...tyre, ...wheel, ...battery];
export const characteristicKeys = [...common, ...categorySpecificFields].map(
  ([key]) => key,
);
const ranges = [
  "price_min",
  "price_max",
  "tread_min",
  "tread_max",
  "stock_min",
  "stock_max",
];
export const filterKeys = [
  ...characteristicKeys,
  ...ranges,
  "in_stock",
  "visibility",
  "without_photo",
];
function categoryFields(kind: string) {
  switch (kind) {
    case "tyre":
      return [...common.filter(([key]) => key !== "condition"), ...tyre];
    case "wheel":
      return wheel;
    case "battery":
      return [brand, ...battery];
    default:
      return [];
  }
}
export function cleanCategoryFilters(values: FilterValues): FilterValues {
  const next = { ...values };
  const allowed = new Set(
    categoryFields(values.kind || "").map(([key]) => key),
  );
  for (const key of characteristicKeys) if (!allowed.has(key)) delete next[key];
  if (values.kind !== "tyre") {
    delete next.tread_min;
    delete next.tread_max;
  }
  return next;
}
export function changeKind(values: FilterValues, kind: string): FilterValues {
  const next: FilterValues = { ...values, kind };
  for (const [key] of categorySpecificFields) delete next[key];
  if (!kind) {
    for (const [key] of common) delete next[key];
    delete next.q;
  }
  delete next.tread_min;
  delete next.tread_max;
  return cleanCategoryFilters(next);
}

export function CatalogFilters({
  values,
  apply,
  admin = false,
  disabled = false,
  storefront = false,
}: {
  values: FilterValues;
  apply: (values: FilterValues) => void;
  admin?: boolean;
  disabled?: boolean;
  storefront?: boolean;
}) {
  const [options, setOptions] = useState<Record<string, string[]>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const kind = values.kind || "";
  useEffect(() => {
    if (!kind || (storefront && kind !== "wheel" && kind !== "battery")) {
      setOptions({});
      setLoading(false);
      setError("");
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setOptions({});
    fetch(
      `/api/${admin ? "admin/" : ""}products/filters?kind=${encodeURIComponent(kind)}`,
      { signal: controller.signal },
    )
      .then(async (response) => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) setOptions(data.options ?? {});
      })
      .catch((e) => {
        if (e.name !== "AbortError" && !controller.signal.aborted)
          setError("Не удалось загрузить значения фильтров.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [admin, kind, revision, storefront]);
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!storefront || !panel.current) return;
    const compact = matchMedia("(max-width: 760px)");
    function update() {
      if (panel.current)
        panel.current.open =
          !compact.matches ||
          kind === "wheel" ||
          kind === "battery" ||
          Boolean(values.price_min || values.price_max);
    }
    update();
    compact.addEventListener("change", update);
    return () => compact.removeEventListener("change", update);
  }, [storefront, kind, values.price_min, values.price_max]);
  const primaryKeys = [
    "size",
    "tyre_width",
    "aspect_ratio",
    "rim_diameter",
    "diameter",
    "width",
  ];
  const fields =
    storefront && kind === "battery"
      ? batteryStorefrontFields
      : categoryFields(kind).filter(
          ([key]) =>
            !storefront || ["pcd", "wheel_offset", "center_bore"].includes(key),
        );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = { ...values };
    for (const key of [...filterKeys, ...(admin ? ["q"] : [])]) {
      if (storefront && primaryKeys.includes(key)) continue;
      delete next[key];
      const value = data.get(key);
      if (typeof value === "string" && value.trim())
        next[key] = kind === "battery" && key !== "q" ? value : value.trim();
    }
    apply(next);
  }
  function range(key: string, label: string, max: number, step = "1") {
    return (
      <fieldset className={`filter-range filter-${key}`}>
        <legend>{label}</legend>
        <div>
          <input
            aria-label={`${label}: от`}
            name={`${key}_min`}
            type="number"
            min="0"
            max={max}
            step={step}
            placeholder="От"
            defaultValue={values[`${key}_min`] || ""}
            onInput={(e) => {
              if (e.currentTarget.value)
                e.currentTarget.value = String(
                  Math.max(0, Math.min(max, e.currentTarget.valueAsNumber)),
                );
            }}
          />
          <span aria-hidden="true">—</span>
          <input
            aria-label={`${label}: до`}
            name={`${key}_max`}
            type="number"
            min="0"
            max={max}
            step={step}
            placeholder="До"
            defaultValue={values[`${key}_max`] || ""}
            onInput={(e) => {
              if (e.currentTarget.value)
                e.currentTarget.value = String(
                  Math.max(0, Math.min(max, e.currentTarget.valueAsNumber)),
                );
            }}
          />
        </div>
      </fieldset>
    );
  }
  return (
    <details
      className={`catalog-filter-panel ${admin ? "admin-filter-panel" : ""}`}
      ref={panel}
      open={storefront}
    >
      <summary>
        {admin ? "Расширенные фильтры" : "Фильтры"}
        {filterKeys.some((key) => values[key] && (admin || key !== "in_stock"))
          ? " · применены"
          : ""}
      </summary>
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            type="button"
            className="secondary"
            onClick={() => setRevision((r) => r + 1)}
          >
            Повторить
          </button>
        </p>
      )}
      {loading && <p role="status">Загружаем параметры…</p>}
      <form key={JSON.stringify(values)} onSubmit={submit}>
        <fieldset className="filter-fields" disabled={disabled}>
          {admin && kind && (
            <label>
              Поиск
              <input
                name="q"
                type="search"
                placeholder="Название, артикул, размер"
                defaultValue={values.q || ""}
              />
            </label>
          )}
          {fields.map(([key, label]) => {
            const available = options[key] ?? [];
            const selected = values[key];
            const choices =
              selected && !available.includes(selected)
                ? [selected, ...available]
                : available;
            return (
              <label key={key} className={`filter-${key}`}>
                {label}
                <select
                  name={key}
                  aria-label={label}
                  defaultValue={selected || ""}
                  disabled={loading || !!error}
                >
                  <option value="">Все</option>
                  {choices.map((value) => (
                    <option key={value} value={value}>
                      {key === "tyre_width"
                        ? value.replace(/ mm$/, " мм").replace(/ in$/, "″")
                        : value}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
          {range("price", "Цена, ₽", 1000000000)}
          {kind === "tyre" &&
            !storefront &&
            range("tread", "Протектор, %", 100, "any")}
          {admin && range("stock", "Запас, ед.", 1000000000)}
          {admin && (
            <>
              <label>
                Видимость
                <select
                  name="visibility"
                  defaultValue={values.visibility || ""}
                >
                  <option value="">Все</option>
                  <option value="visible">Показ включён</option>
                  <option value="hidden">Скрытые</option>
                </select>
              </label>
              <label className="filter-checkbox">
                <input
                  type="checkbox"
                  name="without_photo"
                  value="true"
                  defaultChecked={values.without_photo === "true"}
                />
                Без фото
              </label>
              <label className="filter-checkbox">
                <input
                  type="checkbox"
                  name="in_stock"
                  value="true"
                  defaultChecked={values.in_stock === "true"}
                />
                Только в наличии
              </label>
            </>
          )}
          <div className="filter-actions">
            <button type="submit" disabled={loading || !!error}>
              Применить
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                const next = { ...values };
                for (const key of [
                  ...filterKeys,
                  ...(storefront ? ["radius", "diameter", "tyre_size"] : []),
                  ...(admin ? ["q"] : []),
                ])
                  delete next[key];
                apply(next);
              }}
            >
              Сбросить фильтры
            </button>
          </div>
        </fieldset>
      </form>
    </details>
  );
}
