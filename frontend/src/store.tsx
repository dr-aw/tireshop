import { useEffect, useRef, useState } from "react";

import { ProductPage } from "./product-page";
import { BasketPhoto } from "./basket-photo";
import { SiteHeader, SiteFooter } from "./site-shell";
import {
  catalogPages,
  categoryPath,
  routeFilters,
  productSchema,
  type PageData,
} from "./page-data";
import { ProductGrid } from "./product-grid";
import { PhoneInput, phoneNumber, displayPhone } from "./phone";
import { StorefrontSelection, DiameterIcon } from "./storefront-selection";
import { changeStorefrontKind } from "./storefront-selection-state";
import { useCatalogNavigation } from "./catalog-navigation";
import { CatalogActiveFilters } from "./catalog-active-filters";
import { OrderSteps } from "./order-steps";
import {
  ProductPhotos,
  ProductSpecifications,
  type CatalogDetails,
} from "./catalog-details";

type Product = {
  unit_label?: string;
  details?: CatalogDetails;
  images?: { url: string }[];
  stock?: number;
  id: string;
  name: string;
  unit_price_rub: number;
  available: boolean;
};
type Line = {
  stock?: number;
  image_url?: string;
  unit_label?: string;
  product_id: string;
  name: string;
  quantity: number;
  unit_price_rub: number;
};
type Payload = {
  customer_name: string;
  phone: string;
  comment: string;
  items: {
    product_id: string;
    quantity: number;
    expected_unit_price_rub: number;
  }[];
};
type Attempt = {
  key: string;
  payload: Payload;
  lines: Line[];
  source: "cart" | "quick";
};
type Saved = { attempt: Attempt } | { receipt: string };
const storageKey = "tireshop.checkout.v1";
const rub = (n: number) => `${new Intl.NumberFormat("ru-RU").format(n)} ₽`;
const total = (lines: Line[]) =>
  lines.reduce((sum, line) => sum + line.quantity * line.unit_price_rub, 0);

function readSaved(): { saved?: Saved; error?: string } {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return {};
    const saved = JSON.parse(raw);
    if (typeof saved.receipt === "string") return { saved };
    const a = saved.attempt;
    if (
      typeof a?.key !== "string" ||
      !Array.isArray(a.lines) ||
      !Array.isArray(a.payload?.items) ||
      typeof a.payload.customer_name !== "string" ||
      typeof a.payload.phone !== "string" ||
      typeof a.payload.comment !== "string" ||
      !["cart", "quick"].includes(a.source) ||
      !a.lines.every(
        (l: Line) =>
          typeof l.name === "string" &&
          Number.isSafeInteger(l.quantity) &&
          Number.isSafeInteger(l.unit_price_rub),
      )
    )
      throw Error();
    return { saved };
  } catch {
    // Never silently replace a potentially committed attempt after storage fails.
    return {
      error:
        "Не удалось восстановить отправку. Не отправляйте заявку повторно: свяжитесь с магазином для уточнения.",
    };
  }
}

const productName = (name: string) =>
  name.replace(" — демонстрационный товар", "");

// Both catalog and checkout use the same limits. Reaching one never removes a
// line: deletion is a separate action, so a stray click cannot lose the item.
function QuantityControl({
  value,
  disabled,
  label,
  onChange,
  max = 10000,
}: {
  value: number;
  disabled: boolean;
  label: string;
  onChange: (value: number) => void;
  max?: number;
}) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button
        type="button"
        aria-label={`Уменьшить: ${label}`}
        disabled={disabled || value <= 1}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <input
        aria-label={label}
        type="number"
        min="1"
        max={max}
        step="1"
        value={value}
        disabled={disabled}
        onChange={(e) =>
          onChange(
            Math.max(1, Math.min(max, Math.trunc(Number(e.target.value)) || 1)),
          )
        }
      />
      <button
        type="button"
        aria-label={`Увеличить: ${label}`}
        disabled={disabled || value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </div>
  );
}

function Wheel({ rim = false }: { rim?: boolean }) {
  return (
    <svg viewBox="0 0 200 180" aria-hidden="true">
      <ellipse cx="100" cy="158" rx="64" ry="9" fill="#e5e7eb" />
      <g transform="translate(100 84) rotate(-15)">
        <ellipse rx="60" ry="73" fill={rim ? "#b6bdc5" : "#24272b"} />
        <ellipse
          rx="51"
          ry="65"
          fill="none"
          stroke={rim ? "#e7e9ec" : "#42464b"}
          strokeWidth="5"
          strokeDasharray={rim ? undefined : "3 5"}
        />
        <ellipse rx="35" ry="46" fill={rim ? "#c7cbd1" : "#51565d"} />
        <ellipse rx="27" ry="37" fill="#dce0e5" />
        {[0, 60, 120, 180, 240, 300].map((a) => (
          <ellipse
            key={a}
            cy="-23"
            rx="5"
            ry="9"
            fill="#42464b"
            transform={`rotate(${a})`}
          />
        ))}
        <circle r="11" fill="#8e969f" />
        <circle r="4" fill="#292d32" />
      </g>
    </svg>
  );
}

export function App({ data }: { data: PageData }) {
  const [live, setLive] = useState(false);
  useEffect(() => setLive(true), []);
  return <Store key={String(live)} data={data} live={live} />;
}
function Store({ data, live }: { data: PageData; live: boolean }) {
  const isCart = data.path === "/cart/";
  const productID = /^\/products\/([0-9a-f-]{36})\/?$/i.exec(data.path)?.[1];
  const [initial] = useState(() => (live ? readSaved() : {}));
  const [products, setProducts] = useState<Product[]>(data.products);
  const [catalogError, setCatalogError] = useState("");
  const {
    values: filters,
    navigate: navigateCatalog,
    page: catalogPage,
    query: catalogQuery,
  } = useCatalogNavigation(routeFilters(data.path), live);
  const category = filters.kind || "";
  const catalogHeading =
    catalogPages[category === "tyre" || category === "wheel" ? category : ""]
      .heading;
  const [search, setSearch] = useState(filters.q || "");
  useEffect(() => setSearch(filters.q || ""), [filters.q]);
  const sort =
    filters.sort === "unit_price_rub"
      ? filters.direction === "desc"
        ? "high"
        : "low"
      : filters.sort || "default";
  const [catalogTotal, setCatalogTotal] = useState(data.total);
  const [catalogLoading, setCatalogLoading] = useState(!data.generated);
  const [confirmed, setConfirmed] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [cart, setCart] = useState<Line[]>(() => {
    if (!live) return [];
    try {
      const items = JSON.parse(
        localStorage.getItem("tireshop.cart.v1") || "[]",
      );
      if (!Array.isArray(items) || items.length > 100) return [];
      const ids = new Set<string>();
      return items.filter((i: Line) => {
        if (
          !i ||
          typeof i.product_id !== "string" ||
          ids.has(i.product_id) ||
          typeof i.name !== "string" ||
          !Number.isSafeInteger(i.quantity) ||
          i.quantity < 1 ||
          i.quantity > 10000 ||
          !Number.isSafeInteger(i.unit_price_rub) ||
          i.unit_price_rub < 0
        )
          return false;
        ids.add(i.product_id);
        return true;
      });
    } catch {
      return [];
    }
  });
  useEffect(() => {
    if (!live) return;
    try {
      localStorage.setItem("tireshop.cart.v1", JSON.stringify(cart));
    } catch {
      setMessage(
        "Не удалось сохранить корзину в браузере. Она доступна до закрытия страницы.",
      );
    }
  }, [cart]);
  const [cartNotice, setCartNotice] = useState({ id: 0, text: "" });
  useEffect(() => {
    if (!cartNotice.text) return;
    const timer = window.setTimeout(
      () => setCartNotice((current) => ({ ...current, text: "" })),
      3500,
    );
    return () => window.clearTimeout(timer);
  }, [cartNotice]);
  const [quick, setQuick] = useState<Line[] | null>(null);
  const [attempt, setAttempt] = useState<Attempt | undefined>(
    initial.saved && "attempt" in initial.saved
      ? initial.saved.attempt
      : undefined,
  );
  const [receipt, setReceipt] = useState(
    initial.saved && "receipt" in initial.saved ? initial.saved.receipt : "",
  );
  const [name, setName] = useState(attempt?.payload.customer_name || "");
  const [phone, setPhone] = useState(
    displayPhone(attempt?.payload.phone || ""),
  );
  const [comment, setComment] = useState(attempt?.payload.comment || "");
  const [message, setMessage] = useState(
    initial.error ||
      (attempt
        ? "Есть незавершённая отправка. Повторите её с прежними данными."
        : ""),
  );
  const [blocked, setBlocked] = useState(Boolean(initial.error));
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const checkingStock = useRef(false);
  const [newPrices, setNewPrices] = useState<Line[] | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const selected = attempt?.lines || quick || cart;
  const locked = Boolean(attempt) || busy || blocked || (!isCart && !confirmed);

  useEffect(() => {
    if (!live || isCart) return;
    const controller = new AbortController();
    let sequence = 0;
    const refresh = () => {
      const current = ++sequence;
      setConfirmed(false);
      setCatalogError("");
      fetch(
        productID
          ? `/api/products/${productID}`
          : `/api/products?${catalogQuery}`,
        { signal: controller.signal },
      )
        .then(async (response) => {
          if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw Error(body.error?.message || "Каталог временно недоступен");
          }
          return response.json();
        })
        .then((data) => {
          if (!controller.signal.aborted && current === sequence) {
            setProducts(productID ? [data] : data.items);
            setConfirmed(true);
            setCatalogTotal(productID ? 1 : data.total);
          }
        })
        .catch((e) => {
          if (
            e.name !== "AbortError" &&
            !controller.signal.aborted &&
            current === sequence
          )
            setCatalogError(e.message || "Каталог временно недоступен");
        })
        .finally(() => {
          if (!controller.signal.aborted && current === sequence)
            setCatalogLoading(false);
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [productID, catalogQuery, live, isCart]);
  useEffect(() => {
    if (productID && products[0]) {
      const script = document.getElementById("product-schema");
      if (script)
        script.textContent = JSON.stringify(
          productSchema(products[0], location.origin),
        );
    }
  }, [products, productID]);

  const [stockConfirmed, setStockConfirmed] = useState(false);
  const cartIDs = cart.map((line) => line.product_id).join(",");
  useEffect(() => {
    if (!cartIDs) return;
    const controller = new AbortController();
    const refresh = async () => {
      setStockConfirmed(false);
      let valid = true;
      const stocks = await Promise.all(
        cartIDs.split(",").map(async (id) => {
          try {
            const response = await fetch(
              "/api/products/" + encodeURIComponent(id),
              { signal: controller.signal },
            );
            if (!response.ok) {
              valid = false;
              return [id, 0] as const;
            }
            const product: Product = await response.json();
            return [id, product.available ? (product.stock ?? 0) : 0] as const;
          } catch {
            valid = false;
            return [id, 0] as const;
          }
        }),
      );
      if (!controller.signal.aborted) {
        setStockConfirmed(valid);
        const remaining = new Map(stocks);
        setCart((old) =>
          old.map((line) => ({
            ...line,
            stock: remaining.get(line.product_id) ?? line.stock,
          })),
        );
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [cartIDs]);

  function persist(value: Saved) {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(value));
      return true;
    } catch {
      setBlocked(true);
      setMessage(
        "Браузер не сохраняет отправку. Разрешите хранилище этой вкладки перед оформлением.",
      );
      return false;
    }
  }

  async function send(a: Attempt) {
    // Save BEFORE the network call. A timeout or reload must reuse both the key
    // and the exact payload: generating a new key could duplicate a committed order.
    if (inFlight.current || !persist({ attempt: a })) return;
    inFlight.current = true;
    setAttempt(a);
    setBusy(true);
    setCanEdit(false);
    setNewPrices(null);
    setMessage("Отправляем заявку…");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch("/api/requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": a.key,
        },
        body: JSON.stringify(a.payload),
        signal: controller.signal,
      });
      const data = await response.json();
      if (response.status === 201 && typeof data.request_id === "string") {
        // Remove contacts from browser storage once a durable receipt is known.
        if (!persist({ receipt: data.request_id })) return;
        setReceipt(data.request_id);
        setAttempt(undefined);
        setName("");
        setPhone("");
        setComment("");
        if (a.source === "cart") setCart([]);
        setQuick(null);
        setMessage("");
      } else if (
        response.status === 409 &&
        data.error?.code === "price_changed"
      ) {
        setNewPrices(data.items);
        setCanEdit(true);
        setMessage(
          "Цена изменилась. Проверьте новую сумму и подтвердите отправку.",
        );
      } else {
        // Only definite business/validation failures allow editing. Unknown
        // responses, rate limits and 5xx retain the original attempt for retries.
        setCanEdit(
          ["validation_error", "product_unavailable", "invalid_json"].includes(
            data.error?.code,
          ),
        );
        setMessage(
          data.error?.message ||
            "Приём не подтверждён. Повторите ту же отправку.",
        );
      }
    } catch {
      setMessage(
        "Ответ не получен. Заявка могла сохраниться. Повторите отправку — номер попытки останется прежним.",
      );
    } finally {
      clearTimeout(timer);
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function submit(lines = selected) {
    if (attempt && !newPrices) {
      void send(attempt);
      return;
    }
    if (checkingStock.current || inFlight.current) return;
    if (
      !stockConfirmed ||
      lines.some(
        (l) =>
          l.quantity >
          (cart.find((c) => c.product_id === l.product_id)?.stock ?? 0),
      )
    ) {
      setMessage(
        "Наличие не подтверждено. Проверьте количество или обновите страницу.",
      );
      return;
    }
    checkingStock.current = true;
    setBusy(true);
    try {
      // Recheck quantities immediately before a NEW attempt. An idempotent
      // retry above must keep its original payload even if stock has changed.
      for (let offset = 0; offset < lines.length; offset += 6) {
        const available = await Promise.all(
          lines.slice(offset, offset + 6).map(async (line) => {
            const response = await fetch(
              "/api/products/" + encodeURIComponent(line.product_id),
              { signal: AbortSignal.timeout(10000) },
            );
            if (!response.ok) return false;
            const product: Product = await response.json();
            return product.available && (product.stock ?? 0) >= line.quantity;
          }),
        );
        if (available.some((value) => !value)) {
          setStockConfirmed(false);
          setMessage(
            "Наличие изменилось. Обновите корзину и проверьте количество.",
          );
          return;
        }
      }
      const payload: Payload = {
        customer_name: name,
        phone: phoneNumber(phone),
        comment,
        items: lines.map((l) => ({
          product_id: l.product_id,
          quantity: l.quantity,
          expected_unit_price_rub: l.unit_price_rub,
        })),
      };
      // A confirmed new quote is a NEW business attempt; the old key retains its
      // original price_changed result and must never be reused with changed data.
      await send({
        key: crypto.randomUUID(),
        payload,
        lines,
        source: attempt?.source || (quick ? "quick" : "cart"),
      });
    } catch {
      setStockConfirmed(false);
      setMessage(
        "Не удалось проверить наличие. Обновите корзину и повторите отправку.",
      );
    } finally {
      checkingStock.current = false;
      setBusy(false);
    }
  }

  function add(p: Product) {
    if (!p.available || !p.stock) return;
    const added = Math.min(
      quantities[p.id] || 1,
      p.stock - (cart.find((l) => l.product_id === p.id)?.quantity || 0),
    );
    if (added <= 0) return;
    setCartNotice((previous) => ({
      id: previous.id + 1,
      text:
        p.name +
        " — добавлено в корзину: " +
        added +
        " " +
        (p.unit_label || "шт."),
    }));
    const line = {
      product_id: p.id,
      stock: p.stock,
      name: p.name,
      quantity: quantities[p.id] || 1,
      unit_price_rub: p.unit_price_rub,
      unit_label: p.unit_label || "шт.",
      image_url: p.images?.[0]?.url,
    };
    setReceipt("");
    setMessage("");
    setQuick(null);
    setCart((old) => [
      ...old.filter((l) => l.product_id !== p.id),
      {
        ...line,
        quantity: Math.min(
          p.stock ?? 0,
          line.quantity +
            (old.find((l) => l.product_id === p.id)?.quantity || 0),
        ),
      },
    ]);
  }

  function edit() {
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      setBlocked(true);
      return;
    }
    if (attempt?.source === "quick") setQuick(attempt.lines);
    else setCart(attempt?.lines || []);
    setAttempt(undefined);
    setNewPrices(null);
    setCanEdit(false);
    setMessage("");
  }

  // Keep basket edits local until submission. Once an attempt exists, its
  // saved payload is immutable even if the previous HTTP response was lost.
  function changeQuantity(id: string, quantity: number) {
    if (locked) return;
    const update = (lines: Line[]) =>
      lines.map((line) =>
        line.product_id === id
          ? {
              ...line,
              quantity: Math.max(
                1,
                Math.min(
                  quantity,
                  line.stock ??
                    products.find((p) => p.id === id)?.stock ??
                    line.quantity,
                ),
              ),
            }
          : line,
      );
    if (quick) setQuick((previous) => (previous ? update(previous) : null));
    else setCart(update);
  }
  const visible = products;
  const cartCount = cart.reduce((sum, line) => sum + line.quantity, 0);

  return (
    <>
      <SiteHeader path={data.path} count={cartCount} />
      <div
        className="cart-feedback"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {cartNotice.text && (
          <a key={cartNotice.id} href="#checkout">
            {cartNotice.text}
            <strong className="cart-feedback-action">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M3 3h2l3 13h11l2-9H6" />
                <circle cx="9" cy="20" r="1" />
                <circle cx="18" cy="20" r="1" />
              </svg>
              Перейти в корзину →
            </strong>
          </a>
        )}
      </div>
      <main className={isCart ? "wrap cart-page" : "wrap"}>
        <noscript>
          <p>
            Каталог доступен без JavaScript. Для корзины и проверки актуальной
            цены включите JavaScript.
          </p>
        </noscript>
        {!isCart && catalogError && products.length > 0 && (
          <p role="alert">{catalogError}. Цена и наличие не подтверждены.</p>
        )}
        {isCart ? (
          <a className="back-link" href="/">
            ← Каталог
          </a>
        ) : productID ? (
          products[0] ? (
            <ProductPage
              product={products[0]}
              quantity={quantities[productID] || 1}
              setQuantity={(n) =>
                setQuantities((q) => ({ ...q, [productID]: n }))
              }
              add={() => add(products[0])}
              locked={
                locked ||
                (cart.find((l) => l.product_id === productID)?.quantity || 0) >=
                  (products[0].stock ?? 0)
              }
              fallback={<Wheel rim={products[0].details?.kind === "wheel"} />}
            />
          ) : (
            <p role={catalogError ? "alert" : "status"}>
              {catalogError || "Загружаем товар…"}
            </p>
          )
        ) : (
          <>
            <div className="breadcrumbs">
              <a href="/">Главная</a>
              <span>/</span>Каталог
            </div>
            <div className="page-heading">
              <div>
                <p className="eyebrow">ДЛЯ ГРУЗОВОГО ТРАНСПОРТА</p>
                <h1>
                  {catalogHeading}
                  <span>.</span>
                </h1>
              </div>
              <p>
                Выберите размер.
                <br />
                Остальное согласуем при звонке.
              </p>
            </div>
            <div className="catalog-layout" id="catalog">
              <aside className="filters" aria-label="Категории каталога">
                <h2>Каталог</h2>
                <div className="selection-categories">
                  {[
                    ["", "Все товары"],
                    ["tyre", "Шины"],
                    ["wheel", "Диски"],
                  ].map(([value, label]) => (
                    <a
                      href={categoryPath(value)}
                      key={value}
                      className={
                        category === value
                          ? "category-link selected"
                          : "category-link"
                      }
                      aria-current={category === value ? "page" : undefined}
                      onClick={(event) => {
                        if (
                          event.button !== 0 ||
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey
                        )
                          return;
                        event.preventDefault();
                        navigateCatalog(changeStorefrontKind(filters, value));
                        // Cancel any checkout scroll before the result list changes height.
                        document
                          .getElementById("catalog")
                          ?.scrollIntoView({ behavior: "instant" });
                      }}
                    >
                      {value && <DiameterIcon wheel={value === "wheel"} />}
                      <span>{label}</span>
                    </a>
                  ))}
                </div>
                <a className="catalog-results-link" href="#catalog-results">
                  К товарам <span aria-hidden="true">↓</span>
                </a>
                <StorefrontSelection values={filters} apply={navigateCatalog} />
                <div className="selection-note">
                  <span className="note-icon" aria-hidden="true">
                    ↗
                  </span>
                  <h3>
                    Нужна помощь
                    <br />с выбором?
                  </h3>
                  <p>
                    Добавьте вопрос в комментарий к заявке — разберём детали
                    вместе.
                  </p>
                  <a href="#checkout">К оформлению →</a>
                </div>
              </aside>
              <section
                id="catalog-results"
                tabIndex={-1}
                className="catalog-results"
                aria-label="Товары"
              >
                <div className="catalog-toolbar">
                  <form
                    className="catalog-search-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      navigateCatalog({ ...filters, q: search.trim() });
                    }}
                  >
                    <label className="search">
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        aria-hidden="true"
                      >
                        <circle cx="10" cy="10" r="7" />
                        <path d="m15 15 6 6" />
                      </svg>
                      <input
                        type="search"
                        aria-label="Поиск по каталогу"
                        placeholder="Название или размер, например 315/70"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="catalog-search-button"
                      aria-label="Найти"
                    >
                      <span>Найти</span>
                      <svg
                        width="20"
                        height="20"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <circle cx="10" cy="10" r="7" />
                        <path d="m15 15 6 6" />
                      </svg>
                    </button>
                  </form>
                  <label className="sort">
                    <span>Сортировка</span>
                    <select
                      aria-label="Сортировка"
                      value={sort}
                      onChange={(e) => {
                        const value = e.target.value;
                        navigateCatalog({
                          ...filters,
                          sort:
                            value === "default"
                              ? ""
                              : value === "low" || value === "high"
                                ? "unit_price_rub"
                                : value,
                          direction: value === "high" ? "desc" : "asc",
                        });
                      }}
                    >
                      <option value="default">По умолчанию</option>
                      <option value="low">Сначала дешевле</option>
                      <option value="high">Сначала дороже</option>
                      <option value="name">По названию</option>
                      <option value="brand">По производителю</option>
                    </select>
                  </label>
                </div>
                <CatalogActiveFilters
                  values={filters}
                  apply={navigateCatalog}
                />
                <div className="results-heading">
                  <span>
                    Найдено: <b>{catalogLoading ? "…" : catalogTotal}</b>
                  </span>
                  <span>Цена за единицу продажи · ₽</span>
                </div>
                {catalogError && (
                  <p role="alert" className="notice">
                    {catalogError}{" "}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => location.reload()}
                    >
                      Повторить
                    </button>{" "}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => navigateCatalog({})}
                    >
                      Сбросить подбор
                    </button>
                  </p>
                )}
                {catalogLoading && <p role="status">Загружаем каталог…</p>}
                {!catalogLoading && !catalogError && !visible.length && (
                  <div className="empty-results">
                    <h3>По вашему запросу ничего не найдено</h3>
                    <button
                      className="secondary"
                      onClick={() => {
                        setSearch("");
                        navigateCatalog({});
                      }}
                    >
                      Сбросить подбор
                    </button>
                  </div>
                )}
                <ProductGrid key={catalogQuery}>
                  {visible.map((p) => (
                    <article
                      className="product"
                      key={p.id}
                      onClick={(e) => {
                        if (
                          !(e.target as HTMLElement).closest(
                            "a,button,input,select,textarea,details,label",
                          )
                        )
                          window.location.assign(`/products/${p.id}`);
                      }}
                    >
                      <div className="product-image">
                        <ProductPhotos
                          images={p.images}
                          name={p.name}
                          href={`/products/${p.id}`}
                          fallback={
                            <Wheel
                              rim={
                                p.details?.kind === "wheel" ||
                                p.name.startsWith("Диск")
                              }
                            />
                          }
                        />
                      </div>
                      <div className="product-body">
                        <p
                          className="category"
                          title={[
                            p.details?.kind === "wheel"
                              ? "Грузовой диск"
                              : "Грузовая шина",
                            p.details?.sku,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          {p.details?.kind === "wheel" ||
                          p.name.startsWith("Диск")
                            ? "Грузовой диск"
                            : "Грузовая шина"}
                          {p.details?.sku && ` · ${p.details.sku}`}
                        </p>
                        <h3>
                          <a href={`/products/${p.id}`} title={p.name}>
                            {productName(p.name)}
                          </a>
                        </h3>
                        <p className="price">
                          {rub(p.unit_price_rub)}{" "}
                          <small>/ {p.unit_label || "шт."}</small>
                        </p>
                        <p className="product-stock">
                          В наличии: {p.stock ?? "уточняйте"}{" "}
                          {p.unit_label || "шт."}
                        </p>
                        <div className="product-specifications">
                          <ProductSpecifications details={p.details} />
                        </div>
                        <div className="purchase-row">
                          <QuantityControl
                            max={Math.max(
                              0,
                              (p.stock ?? 0) -
                                (cart.find((l) => l.product_id === p.id)
                                  ?.quantity || 0),
                            )}
                            value={quantities[p.id] || 1}
                            disabled={locked}
                            label={`Количество: ${productName(p.name)}`}
                            onChange={(value) =>
                              setQuantities((prev) => ({
                                ...prev,
                                [p.id]: value,
                              }))
                            }
                          />
                          <button
                            className="add-button"
                            disabled={
                              locked ||
                              !p.available ||
                              !p.stock ||
                              (cart.find((l) => l.product_id === p.id)
                                ?.quantity || 0) >= p.stock
                            }
                            onClick={() => add(p)}
                          >
                            В корзину
                          </button>
                        </div>
                      </div>
                    </article>
                  ))}
                </ProductGrid>
                {!catalogLoading && !catalogError && catalogTotal > 24 && (
                  <nav
                    className="catalog-pagination"
                    aria-label="Страницы каталога"
                  >
                    <a
                      className="secondary"
                      href={categoryPath(
                        category,
                        Math.max(1, catalogPage - 1),
                      )}
                      aria-disabled={catalogPage <= 1}
                      onClick={(e) => {
                        e.preventDefault();
                        if (catalogPage <= 1) return;
                        navigateCatalog(filters, catalogPage - 1);
                        document.getElementById("catalog")?.scrollIntoView();
                      }}
                    >
                      ← Назад
                    </a>
                    <span>
                      Страница {catalogPage} из {Math.ceil(catalogTotal / 24)}
                    </span>
                    <a
                      className="secondary"
                      href={categoryPath(category, catalogPage + 1)}
                      aria-disabled={catalogPage * 24 >= catalogTotal}
                      onClick={(e) => {
                        e.preventDefault();
                        if (catalogPage * 24 >= catalogTotal) return;
                        navigateCatalog(filters, catalogPage + 1);
                        document.getElementById("catalog")?.scrollIntoView();
                      }}
                    >
                      Далее →
                    </a>
                  </nav>
                )}
              </section>
            </div>
          </>
        )}
        <section id="checkout" className="checkout">
          <div className="checkout-heading">
            <div>
              <p className="eyebrow">{isCart ? "МУДРЫЙ ВЫБОР" : "ВАШ ВЫБОР"}</p>
              <h2>
                {quick || attempt?.source === "quick"
                  ? "Быстрая заявка"
                  : "Ваша корзина"}
              </h2>
            </div>
            <span>
              {selected.reduce((sum, line) => sum + line.quantity, 0)} шт.
            </span>
          </div>
          {receipt ? (
            <div className="receipt" role="status">
              <span className="check">✓</span>
              <h3>Заявка получена</h3>
              <p>Мы свяжемся с вами по указанному телефону.</p>
              <small>Номер заявки</small>
              <code>{receipt}</code>
              <button
                className="secondary"
                onClick={() => {
                  try {
                    sessionStorage.removeItem(storageKey);
                    setReceipt("");
                  } catch {
                    setMessage("Не удалось очистить подтверждение.");
                  }
                }}
              >
                Вернуться к покупкам
              </button>
            </div>
          ) : (
            <div className="checkout-content">
              <div className="basket-panel">
                {!selected.length ? (
                  <div className="empty-basket">
                    <span aria-hidden="true">＋</span>
                    <h3>Пока ничего не добавлено</h3>
                    <p>Выберите шины или диски в каталоге.</p>
                    <a href="/#catalog">Перейти к товарам ↑</a>
                  </div>
                ) : (
                  <ul className="basket">
                    {selected.map((l) => (
                      <li key={l.product_id}>
                        <a
                          className="basket-image"
                          href={`/products/${encodeURIComponent(l.product_id)}`}
                          aria-label={`Открыть: ${l.name}`}
                        >
                          <BasketPhoto
                            id={l.product_id}
                            name={l.name}
                            url={
                              l.image_url ||
                              products.find((p) => p.id === l.product_id)
                                ?.images?.[0]?.url
                            }
                            fallback={<Wheel rim={l.name.startsWith("Диск")} />}
                          />
                        </a>
                        <div className="basket-description">
                          <a
                            href={`/products/${encodeURIComponent(l.product_id)}`}
                          >
                            <b>{productName(l.name)}</b>
                          </a>
                          <span>
                            {rub(l.unit_price_rub)} / {l.unit_label || "шт."}
                            <br />
                            На складе: {l.stock ?? "уточняем"}{" "}
                            {l.unit_label || "шт."}
                          </span>
                        </div>
                        <div className="basket-actions">
                          <QuantityControl
                            max={
                              l.stock ??
                              products.find((p) => p.id === l.product_id)
                                ?.stock ??
                              l.quantity
                            }
                            value={l.quantity}
                            disabled={locked}
                            label={`В корзине: ${productName(l.name)}`}
                            onChange={(quantity) =>
                              changeQuantity(l.product_id, quantity)
                            }
                          />
                          <strong>{rub(l.quantity * l.unit_price_rub)}</strong>
                          <button
                            className="remove"
                            disabled={locked}
                            aria-label={`Удалить: ${productName(l.name)}`}
                            onClick={() =>
                              quick
                                ? setQuick(null)
                                : setCart((prev) =>
                                    prev.filter(
                                      (x) => x.product_id !== l.product_id,
                                    ),
                                  )
                            }
                          >
                            Удалить
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="total" aria-live="polite">
                  <span>Итого</span>
                  <strong>{rub(total(selected))}</strong>
                </div>
                {quick && !locked && (
                  <button
                    className="text-button"
                    onClick={() => setQuick(null)}
                  >
                    Вернуться к корзине
                  </button>
                )}
                <p className="basket-caption">
                  Без предоплаты на сайте. Стоимость доставки уточним отдельно.
                </p>
              </div>{" "}
              <form
                className="contact-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  submit();
                }}
              >
                <fieldset disabled={locked}>
                  <legend>Оформление заявки</legend>
                  <label>
                    Имя
                    <input
                      autoComplete="name"
                      required
                      maxLength={100}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <label>
                    Телефон
                    <PhoneInput value={phone} onChange={setPhone} />
                  </label>
                  <label>
                    Комментарий <span className="muted">· необязательно</span>
                    <textarea
                      maxLength={2000}
                      rows={2}
                      value={comment}
                      onChange={(e) => setComment(e.target.value)}
                    />
                  </label>
                </fieldset>
                {message && (
                  <p
                    className="notice"
                    role="status"
                    aria-label="Статус оформления заявки"
                  >
                    {message}
                  </p>
                )}
                {newPrices ? (
                  <div className="quote">
                    <h3>Обновлённые цены</h3>
                    {newPrices.map((l) => (
                      <p key={l.product_id}>
                        {productName(l.name)}: {l.quantity} ×{" "}
                        {rub(l.unit_price_rub)} / {l.unit_label || "шт."}
                      </p>
                    ))}
                    <strong>Итого: {rub(total(newPrices))}</strong>
                    <button
                      type="button"
                      disabled={busy || blocked}
                      onClick={() => submit(newPrices)}
                    >
                      Подтвердить {rub(total(newPrices))}
                    </button>
                  </div>
                ) : (
                  <button
                    type="submit"
                    disabled={
                      !selected.length ||
                      busy ||
                      blocked ||
                      (!attempt && !stockConfirmed)
                    }
                  >
                    {busy
                      ? "Отправляем…"
                      : attempt
                        ? "Повторить отправку"
                        : "Оформить заявку"}
                  </button>
                )}
                {canEdit && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy || blocked}
                    onClick={edit}
                  >
                    Изменить заявку
                  </button>
                )}
                <p className="fineprint">
                  После отправки мы свяжемся с вами, чтобы подтвердить наличие и
                  согласовать доставку.
                </p>
              </form>
            </div>
          )}
        </section>
        <OrderSteps />
      </main>
      <SiteFooter />
    </>
  );
}
