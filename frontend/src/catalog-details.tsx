import {
  ArrowLeftRight,
  ArrowUpDown,
  Battery,
  CalendarDays,
  CircleDashed,
  CircleDot,
  CloudSun,
  Disc3,
  Factory,
  Gauge,
  Globe,
  Layers,
  Ruler,
  ScanBarcode,
  Tag,
  Weight,
  Zap,
  BadgeCheck,
  MoveHorizontal,
  type LucideIcon,
} from "lucide-react";
import { createElement, lazy, Suspense } from "react";
const MaterialEditor = lazy(async () => ({
  default: (await import("./material-editor")).MaterialEditor,
}));
import { MaterialHTML } from "./material-html";
import { catalogKinds } from "./catalog-kinds";
import { useAdjacentPreload } from "./photo-preload";
import { mediaURL } from "./media-url";
import { thumbnailURL } from "./basket-photo";
import { useEffect, useRef, useState, type ReactNode } from "react";
export type CatalogDetails = {
  tyre_width: number | null;
  tyre_width_unit: string;
  aspect_ratio: number | null;
  rim_diameter: number | null;
  sku: string;
  kind: string;
  description: string;
  brand: string;
  model: string;
  production_year: number | null;
  size: string;
  season: string;
  tread_percent: number | null;
  load_index: string;
  speed_index: string;
  location: string;
  condition: string;
  diameter: number | null;
  width: number | null;
  wheel_offset: number | null;
  pcd: string;
  wheel_type: string;
  center_bore: number | null;
  capacity_ah: number | null;
  starting_current_a: number | null;
  polarity: string;
  case_size: string;
  battery_type: string;
  country: string;
  units_per_sale: number;
  review_notes: string;
};
export function emptyDetails(kind = "tyre"): CatalogDetails {
  return {
    tyre_width: null,
    tyre_width_unit: "",
    aspect_ratio: null,
    rim_diameter: null,
    sku: "",
    kind,
    description: "",
    brand: "",
    model: "",
    production_year: null,
    size: "",
    season: "",
    tread_percent: null,
    load_index: "",
    speed_index: "",
    location: "",
    condition: kind === "battery" ? "Новый" : "",
    diameter: null,
    width: null,
    wheel_offset: null,
    pcd: "",
    wheel_type: "",
    center_bore: null,
    capacity_ah: null,
    starting_current_a: null,
    polarity: "",
    case_size: "",
    battery_type: "",
    country: "",
    units_per_sale: 1,
    review_notes: "",
  };
}
export const unitLabel = (d?: CatalogDetails) =>
  (d?.units_per_sale || 1) > 1 ? `комплект (${d!.units_per_sale} шт.)` : "шт.";
export const detailLabels: [keyof CatalogDetails, string, boolean?][] = [
  ["sku", "Артикул"],
  ["brand", "Бренд"],
  ["model", "Модель"],
  ["production_year", "Год выпуска", true],
  ["size", "Размер / маркировка"],
  ["tyre_width", "Ширина шины", true],
  ["aspect_ratio", "Профиль шины, %", true],
  ["rim_diameter", "Посадочный диаметр шины, дюймы", true],
  ["season", "Сезонность"],
  ["tread_percent", "Протектор, %", true],
  ["load_index", "Нагрузка / PR"],
  ["speed_index", "Индекс скорости"],
  ["condition", "Состояние"],
  ["diameter", "Диаметр диска, дюймы", true],
  ["width", "Ширина диска, дюймы", true],
  ["wheel_offset", "Вылет ET, мм", true],
  ["pcd", "Сверловка PCD"],
  ["wheel_type", "Тип диска"],
  ["center_bore", "Диаметр ЦО, мм", true],
  ["capacity_ah", "Ёмкость, А·ч", true],
  ["starting_current_a", "Пусковой ток, А", true],
  ["polarity", "Полярность"],
  ["case_size", "Типоразмер"],
  ["battery_type", "Тип АКБ"],
  ["country", "Страна производства"],
  ["location", "Место хранения"],
];
const categoryDetailKeys = {
  tyre: [
    "size",
    "season",
    "tread_percent",
    "load_index",
    "speed_index",
    "tyre_width",
    "tyre_width_unit",
    "aspect_ratio",
    "rim_diameter",
  ],
  wheel: [
    "size",
    "diameter",
    "width",
    "wheel_offset",
    "pcd",
    "wheel_type",
    "center_bore",
  ],
  battery: [
    "capacity_ah",
    "starting_current_a",
    "polarity",
    "case_size",
    "battery_type",
    "country",
  ],
} satisfies Record<
  (typeof catalogKinds)[number]["kind"],
  (keyof CatalogDetails)[]
>;
const subtypeKeys = new Set<keyof CatalogDetails>(
  Object.values(categoryDetailKeys).flat(),
);
export function detailApplies(kind: string, key: keyof CatalogDetails) {
  const category = catalogKinds.find((entry) => entry.kind === kind)?.kind;
  const keys: readonly (keyof CatalogDetails)[] =
    categoryDetailKeys[category ?? "tyre"];
  return !subtypeKeys.has(key) || keys.includes(key);
}
export function labelsFor(kind: string) {
  return detailLabels
    .filter(([key]) => detailApplies(kind, key))
    .map(([key, label, numeric]): [keyof CatalogDetails, string, boolean?] => [
      key,
      key === "size"
        ? kind === "wheel"
          ? "Маркировка диска"
          : "Размер шины"
        : label,
      numeric,
    ]);
}
export function detailValue(d: CatalogDetails, key: keyof CatalogDetails) {
  if (!detailApplies(d.kind, key)) return null;
  if (key === "tyre_width" && d.tyre_width != null)
    return (
      String(d.tyre_width) +
      (d.tyre_width_unit === "mm"
        ? " мм"
        : d.tyre_width_unit === "in"
          ? "″"
          : "")
    );
  return d[key];
}
export function changeProductKind(
  value: CatalogDetails,
  kind: string,
  existing = false,
): CatalogDetails {
  const next = { ...value, kind };
  const defaults = emptyDetails(kind);
  for (const key of subtypeKeys) Object.assign(next, { [key]: defaults[key] });
  if (kind === "battery") {
    next.units_per_sale = defaults.units_per_sale;
    if (!existing && !next.condition?.trim())
      next.condition = defaults.condition;
  }
  return next;
}
export function ProductPhotos({
  images,
  name,
  fallback,
  href,
}: {
  images?: { url: string }[];
  name: string;
  fallback: ReactNode;
  href?: string;
}) {
  const [selected, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const gesture = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClickUntil = useRef(0);
  const galleryRef = useRef<HTMLDivElement>(null);
  const thumbnailsRef = useRef<HTMLDivElement>(null);
  const changed = useRef(false);
  const index = Math.min(selected, Math.max(0, (images?.length ?? 0) - 1));
  const sources = (images || []).map((image) =>
    mediaURL(image.url, href ? "catalog" : "full"),
  );
  useAdjacentPreload(galleryRef, sources, index, failed);
  useEffect(() => {
    const strip = thumbnailsRef.current;
    const active = strip?.children[index];
    if (!strip || !active) return;
    const frame = strip.getBoundingClientRect();
    const thumb = active.getBoundingClientRect();
    if (thumb.left >= frame.left + 2 && thumb.right <= frame.right - 2) return;
    strip.scrollTo({
      left:
        strip.scrollLeft +
        (thumb.left + thumb.right - frame.left - frame.right) / 2,
    });
  }, [index]);

  function selectPhoto(next: number) {
    changed.current = true;
    setIndex(next);
  }
  if (!images?.length || failed) return <>{fallback}</>;
  return (
    <>
      <div
        className="catalog-photos"
        ref={galleryRef}
        onPointerDown={(e) => {
          if (
            e.isPrimary &&
            e.pointerType !== "mouse" &&
            !(e.target as HTMLElement).closest("button")
          )
            gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (
            g?.id === e.pointerId &&
            Math.abs(e.clientX - g.x) > 12 &&
            Math.abs(e.clientX - g.x) > Math.abs(e.clientY - g.y) * 1.3
          )
            e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerUp={(e) => {
          const g = gesture.current;
          gesture.current = null;
          if (!g || g.id !== e.pointerId) return;
          const dx = e.clientX - g.x,
            dy = e.clientY - g.y;
          if (
            images.length > 1 &&
            Math.abs(dx) >= 45 &&
            Math.abs(dx) > Math.abs(dy) * 1.3
          ) {
            selectPhoto(
              (index + (dx < 0 ? 1 : images.length - 1)) % images.length,
            );
            suppressClickUntil.current = performance.now() + 500;
            e.preventDefault();
          }
        }}
        onPointerCancel={() => {
          gesture.current = null;
        }}
        onClickCapture={(e) => {
          if (performance.now() < suppressClickUntil.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <a
          href={href || mediaURL(images[index].url)}
          target={href ? undefined : "_blank"}
          rel={href ? undefined : "noreferrer"}
          aria-label={href ? `Открыть: ${name}` : undefined}
          className="catalog-photo-link"
        >
          <img
            key={href ? undefined : sources[index]}
            src={sources[index]}
            alt={`${name} — фото ${index + 1}`}
            width={1280}
            height={1280}
            loading={!href && changed.current ? "eager" : "lazy"}
            draggable={false}
            onError={() => setFailed(true)}
            onLoad={(event) => {
              if (
                !changed.current ||
                matchMedia("(prefers-reduced-motion: reduce)").matches
              )
                return;
              event.currentTarget.animate(
                [
                  { opacity: 0.45, transform: "translateX(2%) scale(1.04)" },
                  { opacity: 1, transform: "none" },
                ],
                { duration: 240, easing: "ease-out" },
              );
            }}
          />
        </a>
        {images.length > 1 && (
          <div className="catalog-photo-controls">
            <button
              type="button"
              aria-label={`Предыдущее фото: ${name}`}
              onClick={() =>
                selectPhoto((index + images.length - 1) % images.length)
              }
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m15 6-6 6 6 6" />
              </svg>
            </button>
            <span>
              {index + 1} / {images.length}
            </span>
            <button
              type="button"
              aria-label={`Следующее фото: ${name}`}
              onClick={() => selectPhoto((index + 1) % images.length)}
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m9 6 6 6-6 6" />
              </svg>
            </button>
          </div>
        )}
      </div>
      {!href && images.length > 1 && (
        <div
          className="product-photo-thumbnails"
          ref={thumbnailsRef}
          role="group"
          aria-label="Миниатюры фотографий"
        >
          {sources.map((source, photoIndex) => {
            const thumbnail = thumbnailURL(source);
            return (
              <button
                key={photoIndex}
                type="button"
                aria-label={`Фото ${photoIndex + 1} из ${sources.length}`}
                aria-pressed={index === photoIndex}
                onClick={() => selectPhoto(photoIndex)}
              >
                <span aria-hidden="true">{photoIndex + 1}</span>
                {thumbnail !== source && (
                  <img
                    src={thumbnail}
                    alt=""
                    width={320}
                    height={320}
                    loading="lazy"
                    draggable={false}
                    onError={(event) => {
                      event.currentTarget.hidden = true;
                    }}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
      {!href && (
        <p>
          <a
            href={mediaURL(images[index].url)}
            target="_blank"
            rel="noreferrer"
          >
            Открыть полный кадр ↗
          </a>
        </p>
      )}
    </>
  );
}
export function similarProducts(details?: CatalogDetails) {
  if (!details) return "/";
  const params = new URLSearchParams({ kind: details.kind });
  if (details.kind === "tyre") {
    if (details.size)
      params.set(details.rim_diameter ? "tyre_size" : "size", details.size);
    if (details.rim_diameter)
      params.set("diameter", String(details.rim_diameter));
  } else if (details.kind === "wheel") {
    if (details.diameter) params.set("diameter", String(details.diameter));
    if (details.width) params.set("width", String(details.width));
  } else if (details.kind === "battery") {
    if (details.capacity_ah)
      params.set("capacity_ah", String(details.capacity_ah));
    if (details.polarity) params.set("polarity", details.polarity);
  }
  return "/?" + params;
}

export function publicDetailValue(
  details: CatalogDetails,
  key: keyof CatalogDetails,
) {
  const value = detailValue(details, key);
  if (
    (details.kind === "tyre" && key === "size") ||
    (details.kind === "battery" &&
      (key === "capacity_ah" || key === "polarity"))
  )
    return <a href={similarProducts(details)}>{value}</a>;
  return value;
}

const specIcons: Partial<Record<keyof CatalogDetails, LucideIcon>> = {
  sku: ScanBarcode,
  brand: Factory,
  model: Tag,
  production_year: CalendarDays,
  size: Ruler,
  tyre_width: ArrowLeftRight,
  aspect_ratio: ArrowUpDown,
  rim_diameter: CircleDot,
  season: CloudSun,
  tread_percent: Layers,
  load_index: Weight,
  speed_index: Gauge,
  condition: BadgeCheck,
  diameter: CircleDot,
  width: ArrowLeftRight,
  wheel_offset: MoveHorizontal,
  pcd: CircleDashed,
  wheel_type: Disc3,
  center_bore: CircleDot,
  capacity_ah: Battery,
  starting_current_a: Zap,
  polarity: ArrowLeftRight,
  case_size: Ruler,
  battery_type: Layers,
  country: Globe,
};
export function publicSpecifications(details: CatalogDetails) {
  return labelsFor(details.kind).filter(
    ([key]) => key !== "location" && String(details[key] ?? "").trim() !== "",
  );
}
export function SpecLabel({
  field,
  children,
}: {
  field: keyof CatalogDetails;
  children: ReactNode;
}) {
  const Icon = specIcons[field];
  return (
    <span className="spec-label">
      {Icon && <Icon size={15} aria-hidden="true" />}
      <span>{children}</span>
    </span>
  );
}

export function ProductHighlights({
  details: d,
}: {
  details?: CatalogDetails;
}) {
  if (!d) return null;
  const fields: (keyof CatalogDetails)[] =
    d.kind === "battery"
      ? ["capacity_ah", "polarity", "starting_current_a", "case_size"]
      : d.kind === "wheel"
        ? ["pcd", "wheel_offset", "wheel_type", "production_year"]
        : ["season", "tread_percent", "production_year", "load_index"];
  const entries = fields
    .filter((key) => String(d[key] ?? "").trim())
    .slice(0, 2);
  if (!entries.length) return null;
  return (
    <div className="product-highlights">
      {entries.map((key) => {
        const label = detailLabels.find(([field]) => key === field)?.[1];
        const prefix =
          key === "wheel_offset" ? "ET " : key === "pcd" ? "PCD " : "";
        return (
          <span key={key} title={label}>
            <SpecLabel field={key}>
              <span className="sr-only">{label}: </span>
              {prefix}
              {d[key]}
              {key === "tread_percent" && "%"}
              {key === "capacity_ah" && " А·ч"}
              {key === "starting_current_a" && " А"}
            </SpecLabel>
          </span>
        );
      })}
    </div>
  );
}

export function ProductSpecifications({
  details,
}: {
  details?: CatalogDetails;
}) {
  if (!details) return null;
  const specs = publicSpecifications(details);
  if (!specs.length && !details.description?.trim()) return null;
  return (
    <details className="catalog-specs">
      <summary>{specs.length ? "Характеристики" : "Описание"}</summary>
      {specs.length > 0 && (
        <dl>
          {specs.map(([key, label]) => (
            <div key={key}>
              <dt>
                <SpecLabel field={key}>{label}</SpecLabel>
              </dt>
              <dd>{publicDetailValue(details, key)}</dd>
            </div>
          ))}
        </dl>
      )}
      {/* Яндекс должен индексировать полный текст на странице товара. */}
      {details.description &&
        createElement(
          "noindex",
          null,
          <MaterialHTML value={details.description} />,
        )}
    </details>
  );
}
const batteryNumber = { min: 1, max: 10000, step: 1 };
const numberConstraints: Partial<
  Record<keyof CatalogDetails, { min: number; max: number; step?: number }>
> = {
  tread_percent: { min: 0, max: 100 },
  diameter: { min: 11, max: 25 },
  capacity_ah: batteryNumber,
  starting_current_a: batteryNumber,
};
export function DetailsEditor({
  readOnly = false,
  value,
  onChange,
  existing,
}: {
  readOnly?: boolean;
  value: CatalogDetails;
  onChange: (d: CatalogDetails) => void;
  existing: boolean;
}) {
  const battery = value.kind === "battery";
  const isBundle = existing && value.units_per_sale > 1;
  return (
    <details open className="admin-characteristics">
      <summary>
        {readOnly
          ? "Характеристики товара"
          : "Редактировать характеристики товара"}
      </summary>
      <label>
        Категория
        <select
          aria-label="Категория"
          aria-describedby={isBundle ? "battery-category-help" : undefined}
          value={value.kind}
          onChange={(e) =>
            onChange(changeProductKind(value, e.target.value, existing))
          }
        >
          {catalogKinds.map(({ kind, singular }) => (
            <option
              key={kind}
              value={kind}
              disabled={kind === "battery" && isBundle}
            >
              {singular}
            </option>
          ))}
        </select>
        {isBundle && (
          <small id="battery-category-help" className="fineprint">
            Категория «АКБ» доступна для товаров с поштучной продажей.
          </small>
        )}
      </label>
      <div className="admin-fields">
        {labelsFor(value.kind)
          .filter(
            ([key]) =>
              !["tyre_width", "aspect_ratio", "rim_diameter"].includes(key),
          )
          .map(([key, label, numeric]) => (
            <label key={key} className={`admin-field-${key}`}>
              {label}
              {key === "polarity" ? (
                <select
                  aria-label={label}
                  value={value.polarity ?? ""}
                  onChange={(e) =>
                    onChange({ ...value, polarity: e.target.value })
                  }
                >
                  <option value="">Не указана</option>
                  <option>Прямая</option>
                  <option>Обратная</option>
                </select>
              ) : (
                <input
                  aria-label={label}
                  aria-describedby={
                    key === "size" && value.kind === "tyre"
                      ? "tyre-size-help"
                      : undefined
                  }
                  type={numeric ? "number" : "text"}
                  step="any"
                  {...numberConstraints[key]}
                  value={value[key] ?? ""}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      [key]: numeric
                        ? e.target.value === ""
                          ? null
                          : key === "tread_percent"
                            ? Math.max(0, Math.min(100, e.target.valueAsNumber))
                            : e.target.valueAsNumber
                        : e.target.value,
                    })
                  }
                />
              )}
              {key === "size" && value.kind === "tyre" && (
                <small id="tyre-size-help" className="fineprint">
                  Укажите полный размер, например 205/85R16. Посадочный диаметр
                  (16″) заполнится автоматически при сохранении. Допустимый
                  диаметр — от 11 до 25 дюймов.
                </small>
              )}
            </label>
          ))}
      </div>
      {value.kind === "tyre" && (
        <p className="fineprint">
          Ширина, профиль и посадочный диаметр определяются по размеру шины. Для
          неизвестного формата параметры остаются пустыми.
        </p>
      )}
      <label>
        Штук в единице продажи
        <input
          type="number"
          min={1}
          max={100}
          step={1}
          value={value.units_per_sale}
          disabled={existing || battery}
          onChange={(e) =>
            onChange({ ...value, units_per_sale: e.target.valueAsNumber })
          }
        />
      </label>
      {readOnly ? (
        <MaterialHTML value={value.description} />
      ) : (
        <Suspense fallback={<p>Загрузка редактора…</p>}>
          <MaterialEditor
            value={value.description ?? ""}
            onChange={(description) => onChange({ ...value, description })}
          />
        </Suspense>
      )}
      <label>
        Замечания для проверки
        <textarea
          value={value.review_notes ?? ""}
          onChange={(e) => onChange({ ...value, review_notes: e.target.value })}
        />
      </label>
    </details>
  );
}
