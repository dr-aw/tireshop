import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  GripVertical,
  ImageOff,
  PinOff,
  X,
} from "lucide-react";
import { api, APIError } from "./admin-api";
import { ProductPicker } from "./admin-product-picker";
import type { Product } from "./administrator";
import { BasketPhoto } from "./basket-photo";

type Pin = Pick<
  Product,
  "id" | "name" | "available" | "stock" | "image_url"
> & { sku: string };
type Order = { version: number; items: Pin[] };

function first(items: Pin[], product: Product) {
  const pin = items.find((p) => p.id === product.id) ?? {
    id: product.id,
    name: product.name,
    sku: product.details?.sku ?? "",
    available: product.available,
    stock: product.stock,
    image_url: product.image_url,
  };
  return [pin, ...items.filter((p) => p.id !== pin.id)];
}

export function StorefrontOrderDialog({
  initial,
  close,
  done,
  expired,
}: {
  initial: Product | null;
  close: () => void;
  done: () => void;
  expired: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [original, setOriginal] = useState<Order>();
  const [items, setItems] = useState<Pin[]>([]);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [reload, setReload] = useState(0);
  const [drag, setDrag] = useState<number>();
  const [target, setTarget] = useState<number>();
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setConflict(false);
    setOriginal(undefined);
    setPicking(false);
    api<Order>("products/order", "GET", undefined, undefined, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setOriginal(data);
        setItems(initial && !reload ? first(data.items, initial) : data.items);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (e instanceof APIError && e.status === 401) expired();
        else setError("Не удалось загрузить порядок витрины.");
      });
    return () => controller.abort();
  }, [initial, reload]);

  const changed =
    original &&
    (original.items.length !== items.length ||
      items.some((p, i) => original.items[i]?.id !== p.id));
  function move(from: number, to: number) {
    if (from === to) return;
    const next = items.slice();
    const [pin] = next.splice(from, 1);
    next.splice(to, 0, pin);
    setItems(next);
    setAnnouncement(pin.name + " — место " + (to + 1));
    requestAnimationFrame(() =>
      list.current?.children[to]?.scrollIntoView({ block: "nearest" }),
    );
  }
  async function save() {
    if (!original || !changed || saving || conflict) return;
    setPicking(false);
    setSaving(true);
    setError("");
    try {
      await api("products/order", "PUT", {
        version: original.version,
        product_ids: items.map((p) => p.id),
      });
      done();
    } catch (e) {
      if (e instanceof APIError && e.status === 401) return expired();
      setConflict(e instanceof APIError && e.status === 409);
      setError(
        e instanceof APIError
          ? e.message
          : "Не удалось подтвердить сохранение. Проверьте соединение.",
      );
      setSaving(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="order-title"
      className="account-dialog storefront-order"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) close();
      }}
    >
      <div className="account-row">
        <h2 id="order-title">Порядок витрины</h2>
        <button
          aria-label="Закрыть без сохранения"
          disabled={saving}
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      <small>
        В каждой категории сначала видны подходящие закреплённые товары, затем
        остальные с фото и без. Покупатель может выбрать свою сортировку.
      </small>
      {!original && !error && <p role="status">Загрузка…</p>}
      {original && (
        <>
          <div className="order-tools">
            <strong>Закреплено: {items.length}</strong>
            <button
              disabled={saving || conflict}
              onClick={() => setPicking(!picking)}
            >
              {picking ? "Скрыть поиск" : "+ В начало списка"}
            </button>
          </div>
          {picking && (
            <ProductPicker
              add={(p) => {
                setItems(first(items, p));
                setPicking(false);
                setAnnouncement(p.name + " — место 1");
                if (list.current) list.current.scrollTop = 0;
              }}
            />
          )}
          <span className="order-announcement" role="status">
            {announcement}
          </span>
          {items.length === 0 && (
            <p>Без закреплений первыми будут товары с фото.</p>
          )}
          <ol ref={list} aria-label="Закреплённые товары">
            {items.map((p, index) => (
              <li
                key={p.id}
                data-target={target === index}
                onDragOver={(event) => {
                  if (drag === undefined) return;
                  event.preventDefault();
                  setTarget(index);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (drag !== undefined) move(drag, index);
                  setTarget(undefined);
                  setDrag(undefined);
                }}
              >
                <span
                  className="order-handle"
                  draggable={!saving && !conflict}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", p.id);
                    setDrag(index);
                  }}
                  onDragEnd={() => {
                    setDrag(undefined);
                    setTarget(undefined);
                  }}
                >
                  <GripVertical size={16} aria-hidden="true" />
                  {index + 1}
                </span>
                <span className="admin-thumbnail">
                  <BasketPhoto
                    id={p.id}
                    name=""
                    url={p.image_url}
                    lookup={false}
                    fallback={<ImageOff size={16} />}
                  />
                </span>
                <div>
                  <strong>{p.name}</strong>
                  <small>{p.sku}</small>
                  {(!p.available || !p.stock) && (
                    <small>
                      {!p.available ? "Скрыт" : "Нет в наличии"} · место
                      сохранено
                    </small>
                  )}
                </div>
                <div className="order-controls">
                  {[
                    { label: "В начало", Icon: ArrowUpToLine, to: 0 },
                    { label: "Выше", Icon: ArrowUp, to: index - 1 },
                    { label: "Ниже", Icon: ArrowDown, to: index + 1 },
                    { label: "Открепить", Icon: PinOff, to: null },
                  ].map(({ label, Icon, to }) => (
                    <button
                      key={label}
                      title={label}
                      aria-label={label + ": " + p.name}
                      disabled={
                        saving ||
                        conflict ||
                        (to !== null &&
                          (to === index || to < 0 || to >= items.length))
                      }
                      onClick={() => {
                        if (to !== null) move(index, to);
                        else {
                          setItems(items.filter((item) => item.id !== p.id));
                          setAnnouncement("Откреплено: " + p.name);
                        }
                      }}
                    >
                      <Icon size={17} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {items.length > 1000 && (
        <p role="alert">
          Можно закрепить до 1000 товаров. Открепите лишние позиции.
        </p>
      )}
      <div className="order-tools">
        <button disabled={saving} onClick={close}>
          Отмена
        </button>
        {conflict || (!original && error) ? (
          <button onClick={() => setReload(reload + 1)}>
            {conflict ? "Сбросить правки и обновить" : "Повторить"}
          </button>
        ) : (
          <button
            className="admin-primary"
            disabled={!changed || saving || items.length > 1000}
            onClick={save}
          >
            {saving ? "Сохранение…" : "Сохранить порядок"}
          </button>
        )}
      </div>
    </dialog>
  );
}
