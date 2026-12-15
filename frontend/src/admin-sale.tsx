import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { rub, today } from "./finance-data";
import { api, APIError } from "./admin-api";
import { unitLabel } from "./catalog-details";
import { onSale } from "./admin-quick-filters";
import type { Product } from "./administrator";

export const channels: Record<string, string> = {
  site: "Сайт",
  direct: "Свободная продажа (с/п)",
  drom: "Дром",
  avito: "Авито",
  other: "Другое",
};
function line(product: Product) {
  return { product, quantity: 1, price: product.unit_price_rub };
}

// Match the literal, trimmed substring used by the catalog search.
function highlighted(value: string, query: string) {
  const term = query.trim();
  if (!term) return value;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return value
    .split(new RegExp("(" + escaped + ")", "iu"))
    .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

function Picker({ add }: { add: (p: Product) => void }) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ items: Product[]; total: number }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setPage(undefined);
    setFailed(false);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({
        ...onSale,
        q: query,
        offset: String(offset),
      });
      api<{ items: Product[]; total: number }>("products?" + params)
        .then((data) => {
          if (active) setPage(data);
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, offset]);
  return (
    <div>
      <label>
        Поиск товара
        <input
          autoFocus
          type="search"
          maxLength={200}
          placeholder="Артикул, название или размер"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOffset(0);
          }}
        />
      </label>
      <div className="sale-results">
        {failed
          ? "Не удалось загрузить товары"
          : !page
            ? "Загрузка…"
            : page.items.length === 0
              ? "Нет товаров в наличии"
              : page.items.map((p) => (
                  <button type="button" key={p.id} onClick={() => add(p)}>
                    <strong>{highlighted(p.name, query)}</strong>
                    <br />
                    {p.details?.sku && (
                      <>{highlighted(p.details.sku, query)} · </>
                    )}
                    {p.details?.size &&
                      query.trim() &&
                      p.details.size
                        .toLowerCase()
                        .includes(query.trim().toLowerCase()) &&
                      !p.name.includes(p.details.size) && (
                        <>{highlighted(p.details.size, query)} · </>
                      )}
                    {rub(p.unit_price_rub)} · Остаток {p.stock}{" "}
                    {unitLabel(p.details)}
                  </button>
                ))}
        {offset > 0 && (
          <button type="button" onClick={() => setOffset(offset - 50)}>
            Назад
          </button>
        )}
        {page && offset + page.items.length < page.total && (
          <button type="button" onClick={() => setOffset(offset + 50)}>
            Далее
          </button>
        )}
      </div>
    </div>
  );
}

function PriceFields({
  quantity,
  price,
  maxQuantity,
  amount = false,
  setQuantity,
  setPrice,
}: {
  quantity: number;
  price: number;
  maxQuantity: number;
  amount?: boolean;
  setQuantity: (q: number) => void;
  setPrice: (p: number) => void;
}) {
  return (
    <div className="sale-fields">
      <label>
        Количество
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={maxQuantity}
          value={quantity || ""}
          onChange={(e) => setQuantity(Number(e.target.value))}
        />
      </label>
      <label>
        {amount && quantity === 1 ? "Сумма, руб." : "Цена за ед., руб."}
        <input
          type="number"
          inputMode="numeric"
          min={1}
          placeholder="0"
          value={price || ""}
          onChange={(e) => setPrice(Number(e.target.value))}
        />
      </label>
    </div>
  );
}

export function SaleDialog({
  initial,
  startWithoutStock = false,
  close,
  done,
}: {
  initial: Product | null;
  close: () => void;
  startWithoutStock?: boolean;
  done: (id: string, textDay?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [items, setItems] = useState(() => (initial ? [line(initial)] : []));
  const [picking, setPicking] = useState(!initial);
  const [withoutStock, setWithoutStock] = useState(startWithoutStock);
  const [name, setName] = useState("");
  const [day, setDay] = useState(today);
  const [quantity, setQuantity] = useState(1);
  const [price, setPrice] = useState(0);
  const [channel, setChannel] = useState("direct");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const total = withoutStock
    ? quantity * price
    : items.reduce((sum, i) => sum + i.price * i.quantity, 0);
  const valid =
    Number.isSafeInteger(total) &&
    (withoutStock
      ? name.trim() !== "" &&
        day !== "" &&
        day <= today() &&
        Number.isInteger(quantity) &&
        quantity >= 1 &&
        quantity <= 10000 &&
        Number.isInteger(price) &&
        price >= 1
      : items.length > 0 &&
        items.every(
          (i) =>
            i.quantity >= 1 &&
            i.quantity <= Math.min(10000, i.product.stock) &&
            i.price >= 1 &&
            Number.isInteger(i.quantity) &&
            Number.isInteger(i.price),
        ));
  async function sell() {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ request_id: string }>("requests", "POST", {
        key,
        channel,
        comment,
        ...(withoutStock
          ? {
              text_item: {
                name: name.trim(),
                day,
                quantity,
                unit_price_rub: price,
              },
            }
          : {
              items: items.map((i) => ({
                product_id: i.product.id,
                quantity: i.quantity,
                unit_price_rub: i.price,
              })),
            }),
      });
      done(result.request_id, withoutStock ? day : undefined);
    } catch (e) {
      setError(
        e instanceof APIError && e.status < 500
          ? e.message
          : "Результат не подтверждён. Повторите в этом окне с теми же данными, чтобы не записать продажу дважды.",
      );
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="sale-title"
      className="account-dialog sale-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="account-row">
        <h2 id="sale-title">Новая продажа</h2>
        <button
          type="button"
          aria-label="Закрыть продажу"
          disabled={busy}
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      <fieldset disabled={busy}>
        <div className="sale-mode" role="group" aria-label="Способ оформления">
          {[
            { label: "Из каталога", text: false },
            { label: "Без списания", text: true },
          ].map(({ label, text }) => (
            <button
              key={label}
              type="button"
              aria-pressed={withoutStock === text}
              onClick={() => {
                setWithoutStock(text);
                setError("");
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="sale-fields">
          <label>
            Канал продажи
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
            >
              {Object.entries(channels)
                .filter(([id]) => id !== "site")
                .map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {withoutStock ? (
          <>
            <label>
              Описание продажи
              <input
                autoFocus
                maxLength={300}
                placeholder="Что продали или за что получили оплату"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <PriceFields
              quantity={quantity}
              price={price}
              maxQuantity={10000}
              amount
              setQuantity={setQuantity}
              setPrice={setPrice}
            />
            <label>
              Дата продажи
              <input
                type="date"
                max={today()}
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            {items.map((i, index) => {
              const p = i.product;
              const update = (change: Partial<typeof i>) =>
                setItems(items.map((x) => (x === i ? { ...i, ...change } : x)));
              return (
                <div key={p.id} className="sale-line">
                  <strong>{p.name}</strong>
                  <div className="sale-stock">
                    {p.details?.sku && p.details.sku + " · "}Остаток {p.stock}{" "}
                    {unitLabel(p.details)}
                    {i.quantity > 0 &&
                      i.quantity <= p.stock &&
                      Number.isInteger(i.quantity) &&
                      " → " +
                        (p.stock - i.quantity) +
                        " " +
                        unitLabel(p.details)}
                  </div>
                  <PriceFields
                    quantity={i.quantity}
                    price={i.price}
                    maxQuantity={Math.min(10000, p.stock)}
                    setQuantity={(quantity) => update({ quantity })}
                    setPrice={(price) => update({ price })}
                  />
                  <div className="sale-actions">
                    <button
                      type="button"
                      aria-label={"Удалить " + p.name}
                      onClick={() => {
                        setItems(items.filter((_, n) => n !== index));
                        if (items.length === 1) setPicking(true);
                      }}
                    >
                      Удалить
                    </button>
                    <strong
                      className={
                        i.quantity > p.stock
                          ? "admin-stock-shortage"
                          : undefined
                      }
                    >
                      {i.quantity > p.stock
                        ? "Недостаточно товара"
                        : rub(i.price * i.quantity)}
                    </strong>
                  </div>
                </div>
              );
            })}
            {picking && (
              <Picker
                add={(p) => {
                  const existing = items.find((i) => i.product.id === p.id);
                  setItems(
                    existing
                      ? items.map((i) =>
                          i === existing
                            ? { ...i, quantity: i.quantity + 1 }
                            : i,
                        )
                      : [...items, line(p)],
                  );
                  setPicking(false);
                }}
              />
            )}
            {items.length > 0 && (
              <button
                type="button"
                disabled={items.length >= 100}
                onClick={() => setPicking(!picking)}
              >
                {picking ? "Скрыть поиск" : "+ Добавить товар"}
              </button>
            )}
          </>
        )}
        <label>
          Комментарий
          <input
            maxLength={2000}
            placeholder="Например, номер заказа"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        <div className="sale-total">
          <strong>
            Итого ·{" "}
            {Number.isSafeInteger(total) ? rub(total) : "Проверьте сумму"}
          </strong>
          <small>
            {withoutStock
              ? "Остатки на складе не изменятся."
              : "При подтверждении товары сразу спишутся со склада."}
          </small>
        </div>
        {error && (
          <div className="admin-error" role="alert">
            {error}
          </div>
        )}
        <div className="sale-actions">
          <button type="button" onClick={close}>
            Отмена
          </button>
          <button
            type="button"
            className="sell"
            disabled={!valid}
            onClick={() => void sell()}
          >
            {busy
              ? "Сохраняем…"
              : withoutStock
                ? "Продать без списания"
                : "Продать и списать"}
          </button>
        </div>
      </fieldset>
    </dialog>
  );
}
