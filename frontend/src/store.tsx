import {
  ArrowDownUp,
  ChevronDown,
  LayoutGrid,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Warehouse,
  Truck,
  Headphones,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ViewMode } from "./view-mode";
import { QuantityControl } from "./quantity-control";
import { ProductPage } from "./product-page";
import { BasketPhoto } from "./basket-photo";
import { SiteHeader, SiteFooter } from "./site-shell";
import { catalogKinds } from "./catalog-kinds";
import {
  catalogMeta,
  categoryPath,
  routeFilters,
  productSchema,
  type PageData,
} from "./page-data";
import { ProductGrid } from "./product-grid";
import { PhoneInput, phoneNumber, displayPhone } from "./phone";
import {
  BatteryIcon,
  DiameterIcon,
  StorefrontSelection,
} from "./storefront-selection";
import { changeStorefrontKind } from "./storefront-selection-state";
import { storefrontQuery, useCatalogNavigation } from "./catalog-navigation";
import { CatalogActiveFilters } from "./catalog-active-filters";
import { OrderSteps } from "./order-steps";
import {
  ProductPhotos,
  ProductHighlights,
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
  kind?: string;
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

const categories = [{ kind: "", label: "Все товары" }, ...catalogKinds];
const categoryLabels = {
  tyre: "Грузовая шина",
  wheel: "Грузовой диск",
  battery: "Аккумулятор",
};

function productKind(name: string, kind?: string) {
  const category = catalogKinds.find((category) => category.kind === kind);
  if (category) return category.kind;
  if (/^(?:аккумулятор|акб)(?:\s|$)/i.test(name)) return "battery";
  return name.startsWith("Диск") ? "wheel" : "tyre";
}

function Wheel({ rim = false }: { rim?: boolean }) {
  return (
    <svg className="wheel-art" viewBox="0 0 200 180" aria-hidden="true">
      <ellipse cx="100" cy="158" rx="64" ry="9" fill="#e5e7eb" />
      <g>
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
      </g>
    </svg>
  );
}

function ProductPlaceholder({ kind }: { kind: string }) {
  if (kind !== "battery") return <Wheel rim={kind === "wheel"} />;
  return (
    <svg className="battery-art" viewBox="0 0 200 180" aria-hidden="true">
      <ellipse cx="100" cy="150" rx="70" ry="9" fill="#e5e7eb" />
      <rect x="49" y="45" width="18" height="17" rx="4" fill="#64748b" />
      <rect x="132" y="45" width="18" height="17" rx="4" fill="#b91c1c" />
      <rect x="36" y="61" width="128" height="81" rx="10" fill="#282e37" />
      <rect x="32" y="58" width="136" height="19" rx="5" fill="#475569" />
      <rect x="54" y="91" width="92" height="34" rx="4" fill="#e2e8f0" />
      <path
        d="M71 108h18m-9-9v18m31-9h18"
        fill="none"
        stroke="#334155"
        strokeWidth="4"
        strokeLinecap="round"
      />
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
  const [listView, setListView] = useState(false);
  const [search, setSearch] = useState(filters.q || "");
  useEffect(() => setSearch(filters.q || ""), [filters.q]);
  const sort =
    filters.sort === "unit_price_rub"
      ? filters.direction === "desc"
        ? "high"
        : "low"
      : filters.sort || "default";
  const [catalogTotal, setCatalogTotal] = useState(data.total);
  const [loadedQuery, setLoadedQuery] = useState(() =>
    data.generated ? storefrontQuery(data.path) : null,
  );
  const catalogLoading = !catalogError && loadedQuery !== catalogQuery;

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
  const [cartSaved, setCartSaved] = useState(true);
  useEffect(() => {
    if (!live) return;
    try {
      localStorage.setItem("tireshop.cart.v1", JSON.stringify(cart));
      setCartSaved(true);
    } catch {
      setCartSaved(false);
      setMessage(
        "Корзина доступна только на этой странице. Оформите заявку здесь.",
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
            setLoadedQuery(catalogQuery);
            setConfirmed(true);
            setCatalogTotal(productID ? 1 : data.total);
          }
        })
        .catch((e) => {
          if (
            e.name !== "AbortError" &&
            !controller.signal.aborted &&
            current === sequence
          ) {
            setCatalogError(e.message || "Каталог временно недоступен");
          }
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
  const [stockRevision, setStockRevision] = useState(0);
  const [stockError, setStockError] = useState(false);
  const shortage = cart.some(
    (l) => l.stock !== undefined && l.quantity > l.stock,
  );
  const feedback = useRef<HTMLDivElement>(null);
  const previousReceipt = useRef(receipt);
  useEffect(() => {
    if (newPrices || (receipt && previousReceipt.current !== receipt))
      feedback.current?.focus();
    previousReceipt.current = receipt;
  }, [newPrices, receipt]);
  const cartIDs = cart.map((line) => line.product_id).join(",");
  useEffect(() => {
    if (!cartIDs) return;
    const controller = new AbortController();
    let sequence = 0;
    const refresh = async () => {
      const current = ++sequence;
      setStockConfirmed(false);
      setStockError(false);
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
              return [id, undefined] as const;
            }
            const product: Product = await response.json();
            return [id, product] as const;
          } catch {
            valid = false;
            return [id, undefined] as const;
          }
        }),
      );
      if (!controller.signal.aborted && current === sequence) {
        setStockConfirmed(valid);
        setStockError(!valid);
        const byID = new Map(stocks);
        setCart((old) =>
          old.map((line) => {
            const product = byID.get(line.product_id);
            return {
              ...line,
              kind: product?.details?.kind || line.kind,
              stock: product
                ? product.available
                  ? (product.stock ?? 0)
                  : 0
                : undefined,
            };
          }),
        );
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [cartIDs, stockRevision]);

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
      setMessage("Наличие не подтверждено. Проверьте количество в корзине.");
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
            if (!response.ok) throw Error();
            const product: Product = await response.json();
            return product.available && (product.stock ?? 0) >= line.quantity;
          }),
        );
        if (available.some((value) => !value)) {
          setStockConfirmed(false);
          setStockRevision((r) => r + 1);
          setMessage("Наличие изменилось. Проверьте количество в корзине.");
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
      setStockError(true);
      setMessage("Не удалось проверить наличие. Повторите проверку в корзине.");
    } finally {
      checkingStock.current = false;
      setBusy(false);
    }
  }

  function inCart(p: Product) {
    return cart.find((line) => line.product_id === p.id)?.quantity ?? 0;
  }

  function remaining(p: Product) {
    return p.available ? Math.max(0, (p.stock ?? 0) - inCart(p)) : 0;
  }

  function requested(p: Product) {
    return Math.min(quantities[p.id] || 1, remaining(p) || 1);
  }

  function add(p: Product) {
    if (!remaining(p)) return;
    const added = requested(p);
    if (receipt) {
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        setMessage("Не удалось очистить подтверждение.");
        return;
      }
    }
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
      quantity: added,
      kind: productKind(p.name, p.details?.kind || category),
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
    else {
      setCart(attempt?.lines || []);
      setStockRevision((r) => r + 1);
    }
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
  const visible = loadedQuery === catalogQuery ? products : [];
  const cartCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  // Keep an unsaved cart or a partially filled form on the current page.
  const cartHref =
    !cartSaved || name || phone || comment ? "#checkout" : "/cart/";

  return (
    <>
      <SiteHeader
        headerPhone={data.headerPhone}
        path={data.path}
        count={cartCount}
        cartHref={cartHref}
      />
      <div
        className="cart-feedback"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {cartNotice.text && (
          <a key={cartNotice.id} href={cartHref}>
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
        {productID && catalogError && products.length > 0 && (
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
              quantity={requested(products[0])}
              remaining={remaining(products[0])}
              inCart={inCart(products[0])}
              cartHref={cartHref}
              setQuantity={(n) =>
                setQuantities((q) => ({ ...q, [productID]: n }))
              }
              add={() => add(products[0])}
              locked={locked}
              fallback={
                <ProductPlaceholder
                  kind={productKind(
                    products[0].name,
                    products[0].details?.kind,
                  )}
                />
              }
            />
          ) : (
            <p role={catalogError ? "alert" : "status"}>
              {catalogError || "Загружаем товар…"}
            </p>
          )
        ) : (
          <>
            <section className="catalog-hero" aria-labelledby="catalog-title">
              <h1 id="catalog-title">{catalogMeta(category).heading}</h1>
              <div className="fulfilment">
                <span>
                  <Warehouse aria-hidden="true" size={18} />
                  Самовывоз со склада
                </span>
                <span>
                  <Truck aria-hidden="true" size={19} />
                  Доставка по России
                </span>
              </div>
              <form
                className="catalog-search-form"
                role="search"
                onSubmit={(e) => {
                  e.preventDefault();
                  navigateCatalog({ ...filters, q: search.trim() });
                  document
                    .getElementById("catalog-results")
                    ?.focus({ preventScroll: true });
                  document.getElementById("catalog-results")?.scrollIntoView();
                }}
              >
                <label className="search">
                  <Search size={21} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="Поиск по каталогу"
                    placeholder="Размер или название"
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
                  <Search size={21} aria-hidden="true" />
                </button>
              </form>
            </section>
            <div className="catalog-layout" id="catalog">
              <aside className="filters" aria-label="Категории каталога">
                <h2>
                  <SlidersHorizontal size={20} aria-hidden="true" />
                  Подбор товара
                </h2>
                <div className="selection-categories">
                  {categories.map(({ kind: value, label }) => (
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
                      {value === "battery" ? (
                        <BatteryIcon />
                      ) : value ? (
                        <DiameterIcon wheel={value === "wheel"} />
                      ) : (
                        <LayoutGrid size={17} aria-hidden="true" />
                      )}
                      <span>{label}</span>
                    </a>
                  ))}
                </div>
                <StorefrontSelection values={filters} apply={navigateCatalog} />
                <div className="selection-note">
                  <h3>
                    <Headphones size={20} aria-hidden="true" />
                    Нужна помощь?
                  </h3>
                  <a href="/contacts/">Связаться с магазином →</a>
                  <a href="#checkout">К оформлению →</a>
                </div>
              </aside>
              <section
                id="catalog-results"
                tabIndex={-1}
                className={
                  listView ? "catalog-results list-view" : "catalog-results"
                }
                aria-label="Товары"
              >
                <div className="catalog-toolbar">
                  <h2 className="results-heading">
                    Каталог{" "}
                    <span aria-live="polite" aria-label="Количество товаров">
                      {catalogLoading || catalogError ? "…" : catalogTotal}
                    </span>
                  </h2>
                  <label className="sort">
                    <ArrowDownUp size={17} aria-hidden="true" />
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
                    <ChevronDown size={15} aria-hidden="true" />
                  </label>
                  <ViewMode
                    label="Вид каталога"
                    list={listView}
                    onChange={setListView}
                  />
                </div>
                <CatalogActiveFilters
                  values={filters}
                  apply={navigateCatalog}
                />
                {catalogError && (
                  <p role="alert" className="notice">
                    {catalogError}
                    {visible.length > 0 &&
                      ". Цена и наличие не подтверждены."}{" "}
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
                <ProductGrid key={catalogQuery} listView={listView}>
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
                            <ProductPlaceholder
                              kind={productKind(
                                p.name,
                                p.details?.kind || category,
                              )}
                            />
                          }
                        />
                      </div>
                      <div className="product-body">
                        <p
                          className="category"
                          title={[
                            categoryLabels[
                              productKind(p.name, p.details?.kind || category)
                            ],
                            p.details?.sku,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          {
                            categoryLabels[
                              productKind(p.name, p.details?.kind || category)
                            ]
                          }
                          {p.details?.sku && ` · ${p.details.sku}`}
                        </p>
                        <h3>
                          <a href={`/products/${p.id}`} title={p.name}>
                            {productName(p.name)}
                          </a>
                        </h3>
                        <div className="product-facts">
                          <ProductHighlights details={p.details} />
                        </div>
                        <p className="price">
                          {rub(p.unit_price_rub)}{" "}
                          <small>/ {p.unit_label || "шт."}</small>
                        </p>
                        <p className="product-stock">
                          {inCart(p) ? (
                            <>
                              В корзине: {inCart(p)} из {p.stock}
                            </>
                          ) : (
                            <>
                              В наличии: {p.stock ?? "уточняйте"}{" "}
                              {p.unit_label || "шт."}
                            </>
                          )}
                        </p>
                        <div className="product-specifications">
                          <ProductSpecifications details={p.details} />
                        </div>
                        <div className="purchase-row">
                          <QuantityControl
                            max={remaining(p)}
                            value={requested(p)}
                            disabled={locked || !remaining(p)}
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
                            disabled={locked || !remaining(p)}
                            onClick={() => add(p)}
                          >
                            <ShoppingCart size={17} aria-hidden="true" /> В
                            корзину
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
            <h2>
              {quick || attempt?.source === "quick"
                ? "Быстрая заявка"
                : "Ваша корзина"}
            </h2>
            {!receipt && <span>Позиций: {selected.length}</span>}
          </div>
          {receipt ? (
            <div className="receipt" role="status" ref={feedback} tabIndex={-1}>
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
                    if (isCart || productID) location.assign("/#catalog");
                    else document.getElementById("catalog-results")?.focus();
                  } catch {
                    setMessage("Не удалось очистить подтверждение.");
                  }
                }}
              >
                Вернуться к покупкам
              </button>
            </div>
          ) : (
            <div
              className={
                selected.length ? "checkout-content" : "checkout-content empty"
              }
            >
              <div className="basket-panel">
                {!selected.length ? (
                  <div className="empty-basket">
                    <ShoppingCart size={30} aria-hidden="true" />
                    <h3>Пока ничего не добавлено</h3>
                    <p>Выберите товары в каталоге.</p>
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
                            fallback={
                              <ProductPlaceholder
                                kind={productKind(l.name, l.kind)}
                              />
                            }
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
                            {l.stock === undefined ? (
                              "Наличие не подтверждено"
                            ) : (
                              <>
                                На складе: {l.stock} {l.unit_label || "шт."}
                              </>
                            )}
                            {!attempt &&
                              l.stock !== undefined &&
                              l.quantity > l.stock && (
                                <strong className="stock-alert">
                                  {l.stock
                                    ? "Уменьшите количество"
                                    : "Товар закончился. Удалите его из корзины."}
                                </strong>
                              )}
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
                            disabled={locked || l.stock === 0}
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
                {stockError &&
                  selected.length > 0 &&
                  (!attempt || newPrices) && (
                    <div className="notice" role="alert">
                      Наличие некоторых товаров не подтверждено.{" "}
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setStockRevision((r) => r + 1);
                          setMessage("");
                        }}
                      >
                        Проверить наличие
                      </button>
                    </div>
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
                  <div className="quote" ref={feedback} tabIndex={-1}>
                    <h3>Обновлённые цены</h3>
                    <p>
                      Прежняя сумма: <s>{rub(total(selected))}</s>
                    </p>
                    {newPrices.map((l) => (
                      <p key={l.product_id}>
                        {productName(l.name)}: {l.quantity} ×{" "}
                        {rub(l.unit_price_rub)} / {l.unit_label || "шт."}
                      </p>
                    ))}
                    <strong>Итого: {rub(total(newPrices))}</strong>
                    <button
                      type="button"
                      disabled={busy || blocked || !stockConfirmed || shortage}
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
                      (!attempt && (!stockConfirmed || shortage))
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
