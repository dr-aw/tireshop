import {
  Boxes,
  ListChecks,
  Ellipsis,
  ChartNoAxesCombined,
  FileSpreadsheet,
  LogOut,
  Newspaper,
  Pin,
  Plus,
  ReceiptText,
  RefreshCw,
} from "lucide-react";
import { AdminBusiness, initialBusiness, SaleDebt } from "./admin-business";
import { Modal } from "./admin-modal";
import { AdminFinance, initialFinance } from "./admin-finance";
import { dateLabel, rub, type Period } from "./finance-data";
import { PasswordField } from "./password-field";
import {
  AdminSettings,
  UserIcon,
  roleLabels,
  type Session,
} from "./admin-settings";
import { AdminQuickFilters, onSale } from "./admin-quick-filters";
import { BasketPhoto } from "./basket-photo";
import { RequestTime } from "./request-time";
import { AdminMaterials } from "./admin-materials";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import "./administrator.css";
import { api, APIError } from "./admin-api";
import { AdminExchange } from "./admin-exchange";
import { ThemeToggle } from "./theme-toggle";
import { displayPhone, phoneNumber } from "./phone";
import {
  CatalogFilters,
  changeKind,
  type FilterValues,
} from "./catalog-filters";
import {
  ColumnPicker,
  TableHeaders,
  TableCells,
  readSettings,
  saveSettings,
  type TableSettings,
} from "./admin-table";
import {
  DetailsEditor,
  emptyDetails,
  unitLabel,
  type CatalogDetails,
} from "./catalog-details";
import { catalogKinds } from "./catalog-kinds";

import { AdminPhotoUpload } from "./admin-photo-upload";
import { AdminPhotos, type AdminPhoto } from "./admin-photos";

import { StorefrontOrderDialog } from "./admin-storefront-order";
import { SaleDialog, channels } from "./admin-sale";
export type Product = {
  photos?: AdminPhoto[];
  photo_order?: string[];
  image_url?: string;
  details?: CatalogDetails;
  id: string;
  name: string;
  unit_price_rub: number;
  stock: number;
  available: boolean;
  version: number;
};
type ListedProduct = Product & { pinned_position?: number };
type Item = {
  unit_label?: string;
  product_id: string;
  name: string;
  quantity: number;
  unit_price_rub: number;
};
type Request = {
  day: string;
  channel: string;
  marketplace: string;
  seller: string;
  sold_at: string | null;
  id: string;
  customer_name: string;
  phone: string;
  comment: string;
  status: string;
  version: number;
  total_rub: number;
  created_at: string;
  items: Item[];
};
type Detail = {
  request: Request;
  history: {
    actor: string;
    created_at: string;
    comment: string;
    before: Request;
    after: Request;
  }[];
};
const channelFilters = Object.entries({ "": "Все каналы", ...channels });
const statuses: Record<string, string> = {
  created: "Создано",
  delivery: "Доставка",
  delivered: "Доставлено",
  cancelled: "Отменено",
};
function statusLabel(r: Request, status: string) {
  return r.seller && status === "delivered" ? "Продано" : statuses[status];
}
type Daily = Record<string, { quantity: string; total_rub: string }>;
const saleDate = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
function SalesDay({ day, total }: { day: string; total: Daily[string] }) {
  return (
    <tr className="sales-day">
      <th colSpan={5}>
        <div>
          <time dateTime={day}>
            {saleDate.format(new Date(day)).replace(/\sг\.$/, "")}
          </time>
          <span>
            Продано позиций{" "}
            <strong>{BigInt(total.quantity).toLocaleString("ru-RU")}</strong> на
            сумму <strong>{rub(BigInt(total.total_rub))}</strong>
          </span>
        </div>
      </th>
    </tr>
  );
}
type RequestPage = {
  daily?: Daily;
  items: Request[];
  created_count?: number;
  has_more?: boolean;
};

function requestPage(
  offset: number,
  filters: string[] = [],
  channel = "",
  period?: Period,
) {
  const params = new URLSearchParams({ offset: String(offset), ...period });
  if (channel) params.set("channel", channel);
  for (const status of filters) params.append("status", status);
  return api<RequestPage>(`requests?${params}`);
}

async function countCreatedRequests(
  page: RequestPage,
  offset: number,
  filtered: boolean,
) {
  const visible = page.items.filter((r) => r.status === "created").length;
  const total = page.created_count;
  if (
    typeof total === "number" &&
    Number.isSafeInteger(total) &&
    total >= visible
  )
    return total;

  // The fallback counts created requests across unfiltered pages.
  const created = new Set<string>();
  for (let start = 0; ; start += 50) {
    const { items } =
      !filtered && start === offset ? page : await requestPage(start);
    for (const request of items)
      if (request.status === "created") created.add(request.id);
    if (items.length < 50) return created.size;
  }
}

export function Administrator() {
  const [session, setSession] = useState<Session | null>(null);
  const [release, setRelease] = useState<string>();
  const currentVersion = __APP_RELEASES__[0].version;
  const selectedRelease = __APP_RELEASES__.find(
    (item) => item.version === release,
  );
  const user = session?.username;
  const admin = session?.role === "admin";
  const viewer = session?.role === "viewer";
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("requests");
  const [kind, setKind] = useState("");
  const [productFilters, setProductFilters] = useState<FilterValues>(onSale);
  const [productTotal, setProductTotal] = useState(0);
  const [daily, setDaily] = useState<Daily>({});
  const [requests, setRequests] = useState<Request[]>([]);
  const [sale, setSale] = useState<Product | null | undefined>(undefined);
  const [business, setBusiness] = useState(initialBusiness);
  const [more, setMore] = useState(false);
  const [calendarOrigin, setCalendarOrigin] = useState<string>();
  const [debtOrigin, setDebtOrigin] = useState(false);
  const mainList = tab === "requests" || tab === "products";
  const expire = () => clearSession("Сессия завершена. Войдите снова.");
  function showSection(section: string) {
    setNotice("");
    setError("");
    setMore(false);
    setDebtOrigin(false);
    setTab(section);
  }
  const [finance, setFinance] = useState(initialFinance);
  const [salesRange, setSalesRange] = useState<Period>();
  const [channel, setChannel] = useState("");
  const [requestStatuses, setRequestStatuses] = useState<string[]>([]);
  const [requestHasMore, setRequestHasMore] = useState(false);
  const [createdCount, setCreatedCount] = useState(0);
  const [products, setProducts] = useState<ListedProduct[]>([]);
  const [orderProduct, setOrderProduct] = useState<Product | null>();
  const [choices, setChoices] = useState<Product[]>([]);
  const [offset, setOffset] = useState(0);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [product, setProduct] = useState<Product | null>(null);
  const [savedProduct, setSavedProduct] = useState<Product | null>(null);
  const [removedPhotoIds, setRemovedPhotoIds] = useState<string[]>([]);
  const [photoLocked, setPhotoLocked] = useState(false);
  const publishing =
    product?.available && (!product.version || !savedProduct?.available);
  const createUpload = useRef<{
    hasFiles: boolean;
    upload: (version: number) => Promise<void>;
  }>(null);
  function openProduct(next: Product) {
    setSavedProduct(next);
    setProduct(next);
    setPhotoLocked(false);
    setRemovedPhotoIds([]);
  }
  const [settingsByUser, setSettingsByUser] = useState<
    Record<string, TableSettings>
  >({});
  const settingsKey = JSON.stringify([user, kind]);
  const settingsFor = (category: string) =>
    settingsByUser[JSON.stringify([user, category])] ||
    readSettings(user || "", category);
  const settings = settingsFor(kind);
  function changeSettings(next: TableSettings) {
    setSettingsByUser((old) => ({ ...old, [settingsKey]: next }));
    try {
      saveSettings(user!, next, kind);
    } catch {
      setError("Не удалось сохранить настройки таблицы в браузере");
    }
  }

  function clearSession(message = "") {
    setSession(null);
    setBusiness(initialBusiness());
    setCalendarOrigin(undefined);
    setDebtOrigin(false);
    setMore(false);
    setSalesRange(undefined);
    setFinance(initialFinance());
    setSale(undefined);
    setOrderProduct(undefined);
    setChannel("");
    setTab("requests");
    setDetail(null);
    setProduct(null);
    setRequests([]);
    setDaily({});
    setCreatedCount(0);
    setProducts([]);
    setChoices([]);
    setNotice(message);
    setError("");
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof APIError && e.status === 401) {
        clearSession();
      }
      setError(
        e instanceof Error
          ? e.message
          : "Нет связи с сервером. Обновите данные перед повтором.",
      );
    } finally {
      setBusy(false);
    }
  }
  function applyProductFilters(next: FilterValues) {
    void run(async () => {
      await load("products", 0, kind, settings, next);
      setProductFilters(next);
    });
  }
  function filterByChannel(value: string) {
    void run(() => loadRequests(0, requestStatuses, value));
  }
  async function loadRequests(
    start: number,
    filters = requestStatuses,
    source = channel,
    period: Period | null | undefined = salesRange,
  ) {
    const data = await requestPage(start, filters, source, period ?? undefined);
    const count = await countCreatedRequests(
      data,
      start,
      filters.length > 0 || !!source || !!period,
    );
    setRequests(data.items);
    setDaily(data.daily ?? {});
    setRequestHasMore(data.has_more ?? data.items.length === 50);
    setCreatedCount(count);
    setRequestStatuses(filters);
    setChannel(source);
    setSalesRange(period ?? undefined);
    if (!period) setCalendarOrigin(undefined);
    setOffset(start);
    setTab("requests");
  }

  async function load(
    which: string,
    start: number,
    category = kind,
    order = settings,
    filters = productFilters,
  ) {
    if (which === "requests") {
      return loadRequests(start);
    }
    const params = new URLSearchParams({
      ...filters,
      kind: category,
      offset: String(start),
      sort: order.sort,
      direction: order.direction,
    });
    const data = await api<{ items: ListedProduct[]; total: number }>(
      `products?${params}`,
    );
    setProducts(data.items);
    setProductTotal(data.total);
    setOffset(start);
    setTab(which);
  }
  useEffect(() => {
    let active = true;
    api<Session>("session")
      .then((s) => {
        if (active) setSession(s);
      })
      .catch((e) => {
        if (active && (!(e instanceof APIError) || e.status !== 401))
          setError("Не удалось проверить сессию. Обновите страницу.");
      })
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (user) void run(() => loadRequests(0, []));
  }, [user]);

  async function openRequest(id: string) {
    const d = await api<Detail>(`requests/${id}`);
    setDetail(d);
    setChoices([]);
    if (d.request.items.every((item) => !item.product_id)) return;
    const all: Product[] = [];
    for (let start = 0; start <= 100000; start += 50) {
      const page = (await api<{ items: Product[] }>(`products?offset=${start}`))
        .items;
      all.push(...page);
      if (page.length < 50) break;
    }
    setChoices(all);
  }
  function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    void run(async () => {
      const s = await api<Session>("login", "POST", {
        username: data.get("username"),
        password: data.get("password"),
      });
      form.reset();
      setSession(s);
    });
  }
  return (
    <div
      className="administrator"
      onWheelCapture={(e) => {
        if (
          e.target instanceof HTMLInputElement &&
          e.target.type === "number" &&
          document.activeElement === e.target
        )
          e.target.blur();
      }}
    >
      <header className="admin-header">
        <div className="admin-brand">
          <a href="/">
            tire<span>shop</span>
          </a>
          <button
            className="admin-version"
            aria-haspopup="dialog"
            aria-label={`Что нового в версии ${currentVersion}`}
            title="Что нового"
            onClick={() => setRelease(currentVersion)}
          >
            v{currentVersion}
          </button>
        </div>
        {session ? (
          <span className="admin-username" title={user}>
            <UserIcon />
            <span>{user}</span>
            <small>{roleLabels[session.role]}</small>
          </span>
        ) : (
          <strong>Администратор</strong>
        )}
        <div className="admin-header-actions">
          <ThemeToggle />
          {session && (
            <div>
              <AdminSettings
                session={session}
                disabled={busy}
                signOut={clearSession}
                openRelease={setRelease}
                openRequest={(id) =>
                  void run(async () => {
                    await openRequest(id);
                    setProduct(null);
                    setTab("requests");
                    setDebtOrigin(false);
                    window.scrollTo(0, 0);
                  })
                }
              />
              <button
                className="admin-logout"
                aria-label="Выйти"
                title="Выйти"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api("logout", "POST", {});
                    clearSession();
                  })
                }
              >
                <LogOut size={20} aria-hidden="true" />
                <span>Выйти</span>
              </button>
            </div>
          )}
        </div>
      </header>
      {release && (
        <Modal
          title={`Что нового в версии ${release}`}
          close={() => setRelease(undefined)}
        >
          <div className="admin-release-list" role="group" aria-label="Версии">
            {__APP_RELEASES__.map(({ version }) => (
              <button
                key={version}
                aria-pressed={release === version}
                onClick={() => setRelease(version)}
              >
                v{version}
              </button>
            ))}
          </div>
          {selectedRelease ? (
            <>
              {selectedRelease.date && (
                <small className="admin-release-date">
                  {selectedRelease.published ? "Выпуск от " : "Сборка от "}
                  <time dateTime={selectedRelease.date}>
                    {new Date(selectedRelease.date).toLocaleString("ru-RU", {
                      timeZone: "Asia/Irkutsk",
                      dateStyle: "long",
                      timeStyle: "short",
                    })}
                  </time>
                </small>
              )}
              <ul className="admin-changes">
                {selectedRelease.changes.map((change, index) => (
                  <li key={index}>{change}</li>
                ))}
              </ul>
            </>
          ) : (
            <p>
              Этой версии нет в истории загруженной сборки. Обновите страницу,
              чтобы увидеть последние пять выпусков.
            </p>
          )}
        </Modal>
      )}
      <main className="admin-main">
        {error && (
          <div className="admin-error" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className="admin-notice" role="status">
            {notice}
          </div>
        )}
        {checking ? (
          <p>Проверяем сессию…</p>
        ) : !user ? (
          <form className="admin-card admin-login" onSubmit={login}>
            <h1>Вход для сотрудников</h1>
            <p>Продажи, каталог и остатки магазина</p>
            <label>
              Логин
              <input
                name="username"
                autoComplete="username"
                required
                maxLength={80}
              />
            </label>
            <PasswordField
              label="Пароль"
              name="password"
              autoComplete="current-password"
              required
              maxLength={1024}
            />
            <button className="admin-primary" disabled={busy}>
              Войти
            </button>
          </form>
        ) : (
          <>
            {admin && orderProduct !== undefined && (
              <StorefrontOrderDialog
                initial={orderProduct}
                close={() => setOrderProduct(undefined)}
                expired={expire}
                done={() => {
                  setOrderProduct(undefined);
                  void run(async () => {
                    setNotice("Порядок витрины сохранён");
                    await load("products", offset);
                  });
                }}
              />
            )}
            {sale !== undefined && !viewer && (
              <SaleDialog
                initial={sale}
                close={() => setSale(undefined)}
                done={(id, textDay) => {
                  setSale(undefined);
                  void run(async () => {
                    setNotice(
                      "Продажа № " +
                        id.slice(0, 8) +
                        (textDay
                          ? " оформлена без списания."
                          : " оформлена. Товары списаны."),
                    );
                    if (tab === "requests") await loadRequests(0, [], "", null);
                    else await load(tab, offset);
                  });
                }}
              />
            )}
            <nav className="admin-nav" aria-label="Разделы администрирования">
              <button
                aria-label={
                  createdCount > 0 ? `Продажи (${createdCount})` : "Продажи"
                }
                aria-pressed={tab === "requests"}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setDebtOrigin(false);
                    await load("requests", 0);
                    setProduct(null);
                  })
                }
              >
                <ReceiptText aria-hidden="true" />
                Продажи
                {createdCount > 0 && (
                  <span className="admin-count" aria-hidden="true">
                    {createdCount > 99 ? "99+" : createdCount}
                  </span>
                )}
              </button>
              {!viewer && (
                <button
                  disabled={busy}
                  aria-pressed={tab === "business"}
                  onClick={() => showSection("business")}
                >
                  <ListChecks aria-hidden="true" />
                  Задачи
                </button>
              )}
              <button
                aria-label="Каталог и остатки"
                aria-pressed={tab === "products"}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await load("products", 0);
                    setDetail(null);
                    setDebtOrigin(false);
                  })
                }
              >
                <Boxes aria-hidden="true" />
                <span>
                  Каталог<span className="nav-long"> и остатки</span>
                </span>
              </button>
              {!viewer && (
                <button
                  disabled={busy}
                  aria-pressed={tab === "finance"}
                  onClick={() => showSection("finance")}
                >
                  <ChartNoAxesCombined aria-hidden="true" />
                  Финансы
                </button>
              )}
              <button
                className={viewer ? undefined : "nav-secondary"}
                aria-pressed={tab === "materials"}
                disabled={busy}
                onClick={() => showSection("materials")}
              >
                <Newspaper aria-hidden="true" />
                Материалы
              </button>
              {!viewer && (
                <button
                  className="nav-secondary"
                  aria-label="Обмен XLSX"
                  aria-pressed={tab === "exchange"}
                  disabled={busy}
                  onClick={() => showSection("exchange")}
                >
                  <FileSpreadsheet aria-hidden="true" />
                  <span>
                    Обмен<span className="nav-long"> XLSX</span>
                  </span>
                </button>
              )}
              {!viewer && (
                <button
                  className="nav-more"
                  aria-haspopup="dialog"
                  aria-pressed={tab === "materials" || tab === "exchange"}
                  disabled={busy}
                  onClick={() => setMore(true)}
                >
                  <Ellipsis aria-hidden="true" />
                  Ещё
                </button>
              )}
            </nav>
            {more && !viewer && (
              <Modal title="Ещё" close={() => setMore(false)}>
                <div className="business-more">
                  <button
                    aria-pressed={tab === "materials"}
                    onClick={() => showSection("materials")}
                  >
                    <Newspaper aria-hidden="true" />
                    Материалы
                  </button>
                  <button
                    aria-pressed={tab === "exchange"}
                    onClick={() => showSection("exchange")}
                  >
                    <FileSpreadsheet aria-hidden="true" />
                    Обмен XLSX
                  </button>
                </div>
              </Modal>
            )}
            {tab === "business" && !viewer && (
              <AdminBusiness
                location={business}
                change={setBusiness}
                expired={expire}
                openSales={(day) =>
                  void run(async () => {
                    await loadRequests(0, ["delivered"], "", {
                      from: day,
                      to: day,
                    });
                    setCalendarOrigin(day);
                    setDetail(null);
                    setProduct(null);
                    window.scrollTo(0, 0);
                  })
                }
                openRequest={(id) =>
                  void run(async () => {
                    await openRequest(id);
                    setProduct(null);
                    setTab("requests");
                    setDebtOrigin(true);
                    window.scrollTo(0, 0);
                  })
                }
              />
            )}
            {tab === "finance" && !viewer && (
              <AdminFinance
                session={session}
                filters={finance}
                change={setFinance}
                expired={expire}
                openSales={(period, channel) =>
                  void run(async () => {
                    await loadRequests(0, ["delivered"], channel, {
                      from: period.from,
                      to: period.to,
                    });
                    setCalendarOrigin(undefined);
                    setDebtOrigin(false);
                    setDetail(null);
                    setProduct(null);
                    window.scrollTo(0, 0);
                  })
                }
              />
            )}
            {tab === "materials" && (
              <>
                <div className="admin-heading">
                  <h1>Материалы</h1>
                </div>
                <AdminMaterials role={session.role} />
              </>
            )}
            {!viewer && tab === "exchange" && (
              <AdminExchange
                canImport={admin}
                key={user}
                user={user}
                busy={busy}
                run={run}
              />
            )}
            <div
              className="admin-heading"
              data-section={tab}
              hidden={!mainList}
            >
              <div>
                <h1>{tab === "requests" ? "Продажи" : "Каталог и остатки"}</h1>
                {(detail || product) && (
                  <p>
                    {tab === "requests"
                      ? detail?.request.seller
                        ? detail.request.items.some((item) => !item.product_id)
                          ? "Продажа без списания со склада."
                          : "Товары списаны при оформлении продажи."
                        : "Передача в доставку списывает весь состав заявки со склада."
                      : "Скрытая позиция исчезает с витрины. История заявок сохраняется."}
                  </p>
                )}
              </div>
              <div className="admin-heading-actions">
                <button
                  hidden={!mainList}
                  className="admin-refresh"
                  aria-label="Обновить данные"
                  title="Обновить данные"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await load(tab, offset);
                      if (detail) await openRequest(detail.request.id);
                      setProduct(null);
                    })
                  }
                >
                  <RefreshCw aria-hidden="true" size={18} />
                </button>
                {!viewer && tab === "requests" && !detail && (
                  <button
                    className="sell"
                    disabled={busy}
                    onClick={() => setSale(null)}
                  >
                    <Plus size={18} aria-hidden="true" />
                    Новая продажа
                  </button>
                )}
                {admin && tab === "products" && (
                  <button
                    className="admin-primary"
                    disabled={busy}
                    onClick={() =>
                      openProduct({
                        id: crypto.randomUUID(),
                        name: "",
                        unit_price_rub: 0,
                        stock: 0,
                        available: true,
                        version: 0,
                        details: emptyDetails(kind || undefined),
                      })
                    }
                  >
                    <Plus size={18} aria-hidden="true" />
                    Добавить товар
                  </button>
                )}
              </div>
            </div>
            {tab === "products" && !product && (
              <>
                <div className="admin-filter-group admin-card">
                  <div
                    role="group"
                    className="admin-categories"
                    aria-label="Категория каталога"
                  >
                    {[{ kind: "", label: "Все товары" }, ...catalogKinds].map(
                      ({ kind: value, label }) => (
                        <button
                          key={value}
                          aria-pressed={kind === value}
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              const next = changeKind(productFilters, value);
                              await load(
                                "products",
                                0,
                                value,
                                settingsFor(value),
                                next,
                              );
                              setProductFilters(next);
                              setKind(value);
                            })
                          }
                        >
                          {label}
                        </button>
                      ),
                    )}
                  </div>

                  <AdminQuickFilters
                    values={productFilters}
                    disabled={busy}
                    apply={applyProductFilters}
                  />
                </div>
                <div className="admin-tools">
                  <CatalogFilters
                    admin
                    disabled={busy}
                    values={{ ...productFilters, kind }}
                    apply={applyProductFilters}
                  />

                  <ColumnPicker
                    kind={kind}
                    settings={settings}
                    change={changeSettings}
                  />
                  {admin && (
                    <button
                      className="admin-order-button"
                      disabled={busy}
                      onClick={() => setOrderProduct(null)}
                    >
                      <Pin size={16} aria-hidden="true" /> Порядок витрины
                    </button>
                  )}
                  <p className="admin-result-count">
                    Найдено: <strong>{productTotal}</strong>
                  </p>
                </div>
              </>
            )}
            {tab === "requests" && !detail && (
              <>
                {salesRange && (
                  <div className="fin-active">
                    {dateLabel(salesRange.from)} — {dateLabel(salesRange.to)}
                    <button
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          loadRequests(0, requestStatuses, channel, null),
                        )
                      }
                    >
                      Все даты
                    </button>
                    {!viewer && (
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (calendarOrigin)
                            setBusiness({
                              view: "calendar",
                              day: calendarOrigin,
                            });
                          showSection(calendarOrigin ? "business" : "finance");
                        }}
                      >
                        {calendarOrigin
                          ? "Вернуться к календарю"
                          : "Вернуться к финансам"}
                      </button>
                    )}
                  </div>
                )}
                <div className="admin-filter-group admin-card sales-filters">
                  <fieldset>
                    <legend>Канал продажи</legend>
                    <select
                      aria-label="Канал продажи"
                      disabled={busy}
                      value={channel}
                      onChange={(event) =>
                        filterByChannel(event.currentTarget.value)
                      }
                    >
                      {channelFilters.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <div className="admin-categories">
                      {channelFilters.map(([value, label]) => (
                        <button
                          key={value}
                          disabled={busy}
                          aria-pressed={channel === value}
                          onClick={() => filterByChannel(value)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset>
                    <legend>Статус</legend>
                    <div className="admin-categories">
                      {Object.entries(statuses).map(([status, label]) => (
                        <button
                          key={status}
                          type="button"
                          data-status={status}
                          aria-disabled={busy}
                          aria-pressed={requestStatuses.includes(status)}
                          onClick={() => {
                            if (busy) return;
                            const next = requestStatuses.includes(status)
                              ? requestStatuses.filter(
                                  (value) => value !== status,
                                )
                              : [...requestStatuses, status];
                            void run(() => loadRequests(0, next));
                          }}
                        >
                          {status === "delivered"
                            ? "Доставлено / продано"
                            : label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                </div>{" "}
              </>
            )}
            <div
              className="admin-card admin-table-wrap"
              hidden={!!detail || !!product || !mainList}
            >
              <table
                className={
                  tab === "requests"
                    ? "admin-requests-table"
                    : "admin-products-table"
                }
              >
                <thead>
                  <tr>
                    {tab === "requests" ? (
                      [
                        "Номер / дата",
                        "Канал / покупатель",
                        "Статус",
                        "Сумма",
                        "",
                      ].map((h, i) => <th key={i}>{h}</th>)
                    ) : (
                      <TableHeaders
                        settings={settings}
                        busy={busy}
                        sort={(key) =>
                          void run(async () => {
                            const next = {
                              ...settings,
                              sort: key,
                              direction:
                                settings.sort === key &&
                                settings.direction === "asc"
                                  ? ("desc" as const)
                                  : ("asc" as const),
                            };
                            await load("products", 0, kind, next);
                            changeSettings(next);
                          })
                        }
                      />
                    )}
                  </tr>
                </thead>
                <tbody>
                  {tab === "requests"
                    ? requests.map((r, index) => (
                        <Fragment key={r.id}>
                          {r.day !== requests[index - 1]?.day &&
                            daily[r.day] && (
                              <SalesDay day={r.day} total={daily[r.day]} />
                            )}
                          <tr>
                            <td>
                              <strong>№ {r.id.slice(0, 8)}</strong>
                              <small>
                                <RequestTime
                                  value={r.sold_at ?? r.created_at}
                                />
                              </small>
                            </td>
                            <td>
                              <strong>
                                {channels[r.channel] || "Сайт"}
                                {r.channel === "other" &&
                                  r.marketplace &&
                                  " · " + r.marketplace}
                              </strong>
                              <small>{r.seller || r.customer_name}</small>
                              {r.phone && (
                                <small>
                                  <a href={`tel:${phoneNumber(r.phone)}`}>
                                    {displayPhone(r.phone)}
                                  </a>
                                </small>
                              )}
                            </td>
                            <td>
                              <span className={`admin-status ${r.status}`}>
                                {statusLabel(r, r.status)}
                              </span>
                            </td>
                            <td>{rub(r.total_rub)}</td>
                            <td>
                              <button
                                disabled={busy}
                                onClick={() =>
                                  void run(() => openRequest(r.id))
                                }
                              >
                                Открыть
                              </button>
                            </td>
                          </tr>
                        </Fragment>
                      ))
                    : products.map(({ pinned_position, ...p }) => (
                        <tr
                          key={p.id}
                          className={
                            !p.available
                              ? "admin-hidden-product"
                              : p.stock === 0
                                ? "admin-zero-stock"
                                : undefined
                          }
                        >
                          <TableCells product={p} settings={settings} />
                          <td>
                            <div className="sale-actions">
                              {admin &&
                                (pinned_position ||
                                  (p.available && p.stock > 0)) && (
                                  <button
                                    className="admin-pin"
                                    disabled={busy}
                                    title={
                                      pinned_position
                                        ? "Порядок витрины"
                                        : "Поставить первым на витрине"
                                    }
                                    aria-label={
                                      (pinned_position
                                        ? "Закреплено на месте " +
                                          pinned_position
                                        : "Поставить первым на витрине") +
                                      ": " +
                                      p.name
                                    }
                                    onClick={() =>
                                      setOrderProduct(
                                        pinned_position ? null : p,
                                      )
                                    }
                                  >
                                    <Pin
                                      size={16}
                                      fill={
                                        pinned_position
                                          ? "currentColor"
                                          : "none"
                                      }
                                      aria-hidden="true"
                                    />
                                    {pinned_position}
                                  </button>
                                )}
                              {!viewer && p.available && p.stock > 0 && (
                                <button
                                  className="sell"
                                  disabled={busy}
                                  onClick={() => setSale(p)}
                                >
                                  Продать
                                </button>
                              )}
                              <button
                                disabled={busy}
                                onClick={() => openProduct(p)}
                              >
                                {admin ? "Изменить" : "Открыть"}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                </tbody>
              </table>
              {(tab === "requests" ? requests : products).length === 0 && (
                <p className="admin-empty">
                  {tab === "requests" && requestStatuses.length > 0
                    ? "Нет записей с выбранными статусами"
                    : "Записей пока нет"}
                </p>
              )}
            </div>
            <div
              className="admin-pagination"
              hidden={!!detail || !!product || !mainList}
            >
              <button
                disabled={busy || offset === 0}
                onClick={() => void run(() => load(tab, offset - 50))}
              >
                ← Назад
              </button>
              <span>Страница {offset / 50 + 1}</span>
              <button
                disabled={
                  busy ||
                  (tab === "requests"
                    ? !requestHasMore
                    : offset + 50 >= productTotal)
                }
                onClick={() => void run(() => load(tab, offset + 50))}
              >
                Далее →
              </button>
            </div>
            {tab === "requests" && detail && (
              <RequestEditor
                expired={expire}
                readOnly={viewer}
                key={`${detail.request.id}:${detail.request.version}`}
                detail={detail}
                products={choices}
                busy={busy}
                close={() => {
                  setDetail(null);
                  if (debtOrigin) showSection("business");
                }}
                save={(body) =>
                  void run(async () => {
                    try {
                      await api(`requests/${detail.request.id}`, "PUT", body);
                    } catch (error) {
                      if (
                        error instanceof APIError &&
                        error.code === "insufficient_stock"
                      ) {
                        try {
                          await openRequest(detail.request.id);
                        } catch {
                          throw new Error(
                            `${error.message} Не удалось обновить остатки. Откройте заявку заново.`,
                          );
                        }
                      }
                      throw error;
                    }
                    await load("requests", offset);
                    await openRequest(detail.request.id);
                    setNotice(
                      detail.request.seller
                        ? "Продажа сохранена"
                        : "Заявка сохранена",
                    );
                  })
                }
              />
            )}
            {tab === "products" && product && (
              <form
                className="admin-card admin-editor"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!admin || busy || (product.version > 0 && photoLocked))
                    return;
                  void run(async () => {
                    const payload = removedPhotoIds.length
                      ? {
                          ...product,
                          removed_photo_ids: removedPhotoIds,
                          photo_order: (product.photos ?? [])
                            .filter(({ id }) => !removedPhotoIds.includes(id))
                            .map(({ id }) => id),
                        }
                      : product;
                    const saved = await api<Product>(
                      product.version ? `products/${product.id}` : "products",
                      product.version ? "PUT" : "POST",
                      payload,
                    );
                    if (!product.version && createUpload.current?.hasFiles) {
                      openProduct(saved);
                      setProducts((items) => [saved, ...items]);
                      setNotice("Товар сохранён");
                      await createUpload.current.upload(saved.version);
                      await load("products", offset);
                      return;
                    }
                    setProduct(null);
                    await load("products", offset);
                    setNotice("Товар сохранён");
                  });
                }}
              >
                <div className="admin-editor-heading">
                  <h2>
                    {!admin
                      ? "Просмотр товара"
                      : product.version
                        ? "Редактирование товара"
                        : "Новый товар"}
                  </h2>
                  {product.version > 0 && (
                    <a
                      className="admin-card-link"
                      href={`/products/${product.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Карточка товара <span aria-hidden="true">↗</span>
                    </a>
                  )}
                </div>
                <fieldset
                  disabled={
                    !admin || busy || (product.version > 0 && photoLocked)
                  }
                >
                  <label>
                    Название
                    <input
                      required
                      maxLength={300}
                      value={product.name}
                      onChange={(e) =>
                        setProduct({ ...product, name: e.target.value })
                      }
                    />
                  </label>
                  <div className="admin-fields">
                    <label>
                      {(product.details?.units_per_sale || 1) > 1
                        ? `Цена за ${unitLabel(product.details)}, ₽`
                        : "Цена за штуку, ₽"}
                      <input
                        type="number"
                        required
                        min={0}
                        max={Number.MAX_SAFE_INTEGER}
                        step={1}
                        value={product.unit_price_rub}
                        onChange={(e) =>
                          setProduct({
                            ...product,
                            unit_price_rub: Math.max(
                              0,
                              e.target.valueAsNumber || 0,
                            ),
                          })
                        }
                      />
                    </label>
                    <label>
                      {(product.details?.units_per_sale || 1) > 1
                        ? "Текущий остаток, комплектов"
                        : "Текущий остаток, шт."}
                      <input
                        type="number"
                        required
                        min={publishing ? 1 : 0}
                        max={Number.MAX_SAFE_INTEGER}
                        step={1}
                        value={product.stock}
                        onChange={(e) =>
                          setProduct({
                            ...product,
                            stock: e.target.valueAsNumber,
                          })
                        }
                      />
                    </label>
                  </div>
                </fieldset>
                {admin && (
                  <AdminPhotoUpload
                    createUploadRef={createUpload}
                    photoCount={product.photos?.length ?? 0}
                    key={product.id}
                    productId={product.id}
                    version={product.version}
                    dirty={
                      product !== savedProduct || removedPhotoIds.length > 0
                    }
                    busy={busy}
                    run={run}
                    lock={setPhotoLocked}
                    apply={({ photos, version }) => {
                      const next = {
                        ...product,
                        photos,
                        image_url: photos[0]?.url ?? product.image_url,
                        version,
                      };
                      setProduct(next);
                      setSavedProduct(next);
                      setProducts((items) =>
                        items.map((item) =>
                          item.id === next.id ? next : item,
                        ),
                      );
                    }}
                    reload={async () => {
                      await load("products", offset);
                      setProduct(null);
                    }}
                  />
                )}
                <fieldset
                  disabled={
                    !admin || busy || (product.version > 0 && photoLocked)
                  }
                >
                  {admin ? (
                    <AdminPhotos
                      photos={product.photos ?? []}
                      removedIds={removedPhotoIds}
                      toggleRemoval={(id) =>
                        setRemovedPhotoIds((ids) =>
                          ids.includes(id)
                            ? ids.filter((removed) => removed !== id)
                            : [...ids, id],
                        )
                      }
                      move={(photos) =>
                        setProduct({
                          ...product,
                          photos,
                          photo_order: photos.map((p) => p.id),
                        })
                      }
                    />
                  ) : (
                    product.photos?.map((p) => (
                      <img
                        key={p.id}
                        width="96"
                        src={p.url}
                        alt={product.name}
                      />
                    ))
                  )}
                  {product.details && (
                    <DetailsEditor
                      readOnly={!admin}
                      value={product.details}
                      existing={product.version > 0}
                      onChange={(details) =>
                        setProduct({ ...product, details })
                      }
                    />
                  )}
                  <label className="admin-check">
                    <input
                      type="checkbox"
                      checked={product.available}
                      onChange={(e) =>
                        setProduct({ ...product, available: e.target.checked })
                      }
                    />
                    Показывать на витрине
                  </label>
                  {product.stock === 0 && product.available && (
                    <p role="status">
                      {!publishing
                        ? "При нулевом остатке товар будет в архиве."
                        : "Чтобы опубликовать товар, укажите количество больше нуля."}
                    </p>
                  )}
                </fieldset>
                <div className="admin-actions">
                  {admin && (
                    <button
                      className="admin-primary"
                      disabled={busy || (product.version > 0 && photoLocked)}
                    >
                      Сохранить товар
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || (product.version > 0 && photoLocked)}
                    onClick={() => setProduct(null)}
                  >
                    Закрыть
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function ItemName({ item }: { item: Item }) {
  if (!item.product_id) return <strong>{item.name}</strong>;
  return (
    <a
      className="admin-product-link"
      href={`/products/${item.product_id}`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {item.name}
    </a>
  );
}

function RequestEditor({
  expired,
  readOnly,
  detail,
  products,
  busy,
  close,
  save,
}: {
  expired: () => void;
  readOnly: boolean;
  detail: Detail;
  products: Product[];
  busy: boolean;
  close: () => void;
  save: (body: unknown) => void;
}) {
  const r = detail.request;
  const [items, setItems] = useState(r.items);
  const [status, setStatus] = useState(r.status);
  const [comment, setComment] = useState("");
  const [add, setAdd] = useState("");
  const editable = !readOnly && r.status === "created";
  const stockBlocked =
    editable &&
    status === "delivery" &&
    items.some((item) => {
      const p = products.find((p) => p.id === item.product_id);
      return (
        !p ||
        !p.available ||
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > p.stock
      );
    });
  const allowed = [
    r.status,
    ...(r.status === "created"
      ? ["delivery"]
      : r.status === "delivery"
        ? ["delivered"]
        : []),
    ...(r.status !== "cancelled" ? ["cancelled"] : []),
  ];
  return (
    <section className="admin-card admin-editor">
      <h2>
        {r.seller ? "Продажа" : "Заявка"} № {r.id.slice(0, 8)}
      </h2>
      <p>
        {r.seller ? (
          <>
            {channels[r.channel]} {r.channel === "other" && r.marketplace} ·{" "}
            {r.seller} ·{" "}
          </>
        ) : (
          <>
            {r.customer_name} ·{" "}
            <a href={`tel:${phoneNumber(r.phone)}`}>{displayPhone(r.phone)}</a>{" "}
            ·{" "}
          </>
        )}
        <RequestTime
          value={r.seller ? (r.sold_at ?? r.created_at) : r.created_at}
        />
      </p>
      {!readOnly &&
        r.sold_at &&
        (r.status === "delivered" || r.status === "cancelled") && (
          <SaleDebt sale={r} expired={expired} />
        )}
      <p className="admin-comment">
        {r.seller ? "Комментарий" : "Комментарий покупателя"}:{" "}
        {r.comment || "—"}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (readOnly || stockBlocked) return;
          save({
            version: r.version,
            status,
            comment,
            ...(editable
              ? {
                  items: items.map(({ product_id, quantity }) => ({
                    product_id,
                    quantity,
                  })),
                }
              : {}),
          });
        }}
      >
        <fieldset disabled={busy || readOnly}>
          <h3>{r.seller ? "Состав продажи" : "Состав заявки"}</h3>
          {items.map((item) => {
            const product = products.find((p) => p.id === item.product_id);
            return (
              <div className="admin-line" key={item.product_id}>
                <div className="admin-product-name">
                  {item.product_id && (
                    <span className="admin-thumbnail" aria-hidden="true">
                      <BasketPhoto
                        key={product?.image_url}
                        id={item.product_id}
                        name=""
                        url={product?.image_url}
                        lookup={false}
                        fallback="—"
                      />
                    </span>
                  )}
                  <div>
                    <ItemName item={item} />
                    <small>
                      {rub(item.unit_price_rub)} / {item.unit_label || "шт."}
                      <br />
                      {item.product_id ? (
                        <>
                          На складе: {product?.stock ?? "неизвестно"}{" "}
                          {item.unit_label || "шт."}
                        </>
                      ) : (
                        "Без списания"
                      )}
                      {editable && item.quantity > (product?.stock ?? 0) && (
                        <span className="admin-stock-shortage" role="status">
                          {" "}
                          — недостаточно для отправки
                        </span>
                      )}
                    </small>
                  </div>
                </div>
                <label>
                  Количество
                  <input
                    aria-label={`Количество: ${item.name}`}
                    type="number"
                    required
                    min={1}
                    max={10000}
                    step={1}
                    disabled={!editable}
                    value={item.quantity}
                    onChange={(e) =>
                      setItems(
                        items.map((i) =>
                          i.product_id === item.product_id
                            ? { ...i, quantity: e.target.valueAsNumber }
                            : i,
                        ),
                      )
                    }
                  />
                </label>
                <strong>{rub(item.quantity * item.unit_price_rub)}</strong>
                {editable && (
                  <button
                    type="button"
                    onClick={() =>
                      setItems(
                        items.filter((i) => i.product_id !== item.product_id),
                      )
                    }
                  >
                    Убрать
                  </button>
                )}
              </div>
            );
          })}
          {editable ? (
            <div className="admin-add">
              <label>
                Добавить позицию
                <select value={add} onChange={(e) => setAdd(e.target.value)}>
                  <option value="">Выберите товар</option>
                  {products
                    .filter(
                      (p) =>
                        p.available &&
                        !items.some((i) => i.product_id === p.id),
                    )
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {rub(p.unit_price_rub)} · {p.stock}{" "}
                        {unitLabel(p.details)}
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!add}
                onClick={() => {
                  const p = products.find((p) => p.id === add);
                  if (p)
                    setItems([
                      ...items,
                      {
                        product_id: p.id,
                        name: p.name,
                        unit_price_rub: p.unit_price_rub,
                        unit_label: unitLabel(p.details),
                        quantity: 1,
                      },
                    ]);
                  setAdd("");
                }}
              >
                Добавить
              </button>
            </div>
          ) : (
            <p>
              {readOnly
                ? "Только просмотр"
                : r.seller
                  ? "Состав продажи зафиксирован."
                  : "После отправки состав зафиксирован."}
            </p>
          )}
          <p className="admin-total">
            Итого:{" "}
            {rub(
              items.reduce((sum, i) => sum + i.quantity * i.unit_price_rub, 0),
            )}
          </p>
          {!r.seller && (
            <p>
              Сохранённые позиции сохраняют цену заявки. Новые позиции
              рассчитываются по текущей цене каталога при сохранении.
            </p>
          )}
          <label>
            Статус
            <select
              className={`admin-status ${status}`}
              aria-label="Статус"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              {allowed.map((s) => (
                <option key={s} value={s}>
                  {statusLabel(r, s)}
                </option>
              ))}
            </select>
          </label>
          {stockBlocked && (
            <p className="admin-notice">
              Отправка недоступна: проверьте количество и остатки позиций.
            </p>
          )}
          {status === "cancelled" && items.some((item) => item.product_id) && (
            <p>Отмена не возвращает товар на склад автоматически.</p>
          )}
          {!readOnly && (
            <>
              <label>
                Комментарий сотрудника{" "}
                {status === "cancelled" ? "(обязательно)" : "(в историю)"}
                <textarea
                  value={comment}
                  maxLength={2000}
                  required={status === "cancelled"}
                  onChange={(e) => setComment(e.target.value)}
                />
              </label>
              <div className="admin-actions">
                <button
                  className="admin-primary"
                  disabled={items.length === 0 || stockBlocked}
                >
                  {r.seller ? "Сохранить продажу" : "Сохранить заявку"}
                </button>
              </div>
            </>
          )}
        </fieldset>
        <button type="button" onClick={close}>
          Закрыть
        </button>
      </form>
      <h3>История изменений</h3>
      {detail.history.length === 0 ? (
        <p>Изменений пока нет.</p>
      ) : (
        detail.history.map((event) => (
          <details key={event.after.version}>
            <summary>
              <RequestTime value={event.created_at} /> · {event.actor} ·{" "}
              <span className={`admin-status ${event.before.status}`}>
                {statusLabel(r, event.before.status)}
              </span>{" "}
              →{" "}
              <span className={`admin-status ${event.after.status}`}>
                {statusLabel(r, event.after.status)}
              </span>{" "}
              · версия {event.after.version}
            </summary>
            <p className="admin-comment">
              {event.comment || "Без комментария"}
            </p>
            <div className="admin-fields">
              {[event.before, event.after].map((snapshot, i) => (
                <div key={i}>
                  <strong>
                    {i === 0 ? "До" : "После"}: {rub(snapshot.total_rub)}
                  </strong>
                  <ul>
                    {snapshot.items.map((item) => (
                      <li key={item.product_id}>
                        <ItemName item={item} /> — {item.quantity}{" "}
                        {item.unit_label || "шт."} × {rub(item.unit_price_rub)}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </details>
        ))
      )}
      <small>
        Последние 100 изменений. Полная история хранится на сервере.
      </small>
    </section>
  );
}
