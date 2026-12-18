import { useEffect, useState } from "react";
import { api } from "./admin-api";
import { rub } from "./finance-data";
import { unitLabel } from "./catalog-details";
import { onSale } from "./admin-quick-filters";
import type { Product } from "./administrator";

// Match the literal, trimmed substring used by the catalog search.
function highlighted(value: string, query: string) {
  const term = query.trim();
  if (!term) return value;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return value
    .split(new RegExp("(" + escaped + ")", "iu"))
    .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

export function ProductPicker({ add }: { add: (p: Product) => void }) {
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
