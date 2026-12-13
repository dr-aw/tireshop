import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { rub } from "./finance-data";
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
                    <strong>{p.name}</strong>
                    <br />
                    {p.details?.sku && p.details.sku + " · "}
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

export function SaleDialog({
  initial,
  close,
  done,
}: {
  initial: Product | null;
  close: () => void;
  done: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [items, setItems] = useState(() => (initial ? [line(initial)] : []));
  const [picking, setPicking] = useState(!initial);
  const [channel, setChannel] = useState("direct");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const total = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
  const valid =
    items.length > 0 &&
    Number.isSafeInteger(total) &&
    items.every(
      (i) =>
        i.quantity >= 1 &&
        i.quantity <= Math.min(10000, i.product.stock) &&
        i.price >= 1 &&
        Number.isInteger(i.quantity) &&
        Number.isInteger(i.price),
    );
  async function sell() {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ request_id: string }>("requests", "POST", {
        key,
        channel,
        comment,
        items: items.map((i) => ({
          product_id: i.product.id,
          quantity: i.quantity,
          unit_price_rub: i.price,
        })),
      });
      done(result.request_id);
    } catch (e) {
      setError(
        e instanceof APIError && e.status < 500
          ? e.message
          : "Результат не подтверждён. Повторите в этом окне с теми же данными, чтобы избежать двойного списания.",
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
                  " → " + (p.stock - i.quantity) + " " + unitLabel(p.details)}
              </div>
              <div className="sale-fields">
                <label>
                  Количество
                  <input
                    type="number"
                    min={1}
                    max={Math.min(10000, p.stock)}
                    value={i.quantity || ""}
                    onChange={(e) =>
                      update({ quantity: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  Цена за ед., руб.
                  <input
                    type="number"
                    min={1}
                    value={i.price || ""}
                    onChange={(e) => update({ price: Number(e.target.value) })}
                  />
                </label>
              </div>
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
                    i.quantity > p.stock ? "admin-stock-shortage" : undefined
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
                      i === existing ? { ...i, quantity: i.quantity + 1 } : i,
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
          <small>При подтверждении товары сразу спишутся со склада.</small>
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
            {busy ? "Списываем…" : "Продать и списать"}
          </button>
        </div>
      </fieldset>
    </dialog>
  );
}
