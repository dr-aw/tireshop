import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { api, APIError } from "./admin-api";
import "./admin-exchange.css";

const labels = {
  add: "＋ К добавлению",
  update: "✎ К изменению",
  disable: "− К отключению",
  same: "= Совпадает",
  error: "! Требует разбора",
};
type Status = keyof typeof labels;
type Filter = Status | "all";
type Change = { field: string; before: unknown; after: unknown };
type Row = {
  key: string;
  sku: string;
  name: string;
  status: Status;
  message?: string;
  changes: Change[];
};
type Preview = {
  id: string;
  kind: string;
  rows: Row[];
  selected: string[];
  revision: number;
  applied: boolean;
  missingColumns?: string[];
  emptyBook?: boolean;
};
type Job = Preview | { id: string; pending: true };
async function awaitPreview(job: Job): Promise<Preview> {
  while ("pending" in job) {
    await new Promise((resolve) => window.setTimeout(resolve, 600));
    job = await api<Job>(path(job.id));
  }
  return job;
}
type Export = {
  id: string;
  tyre: string;
  wheel: string;
  counts?: { tyre: number; wheel: number };
  requestedAt?: string;
};
type Review = {
  id?: string;
  file?: string;
  filter: Filter;
  query: string;
  row?: string;
};

const statuses = Object.keys(labels) as Status[];
const actionable = (row: Row) =>
  row.status !== "same" && row.status !== "error";
const path = (id: string) => `exchange/imports/${encodeURIComponent(id)}`;
const stockFields = [
  "stock",
  "quantity",
  "Количество",
  "Количество комплектов",
];

function formatValue(value: unknown) {
  if (value == null || value === "") return "Пусто";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

const numericFields = new Set([
  ...stockFields,
  "Цена",
  "Цена(Руб)",
  "Год выпуска",
  "Остаток",
  "Диаметр",
  "Ширина",
  "Вылет",
  "Диаметр ЦО(Dia)",
  "Количество дисков в комплекте",
]);

function fieldLabel(field: string, kind: string) {
  if (field === "stock" || field === "quantity")
    return kind === "wheel" ? "Количество комплектов" : "Количество шин";
  return field;
}

function fieldSummary(change: Change, kind: string) {
  const label = fieldLabel(change.field, kind);
  if (change.field === "Доступность" && change.before === "Отключён")
    return "Был отключён → будет включён";
  if (!numericFields.has(change.field)) return label;
  const previous = formatValue(change.before);
  const next = formatValue(change.after);
  const before = Number(previous.replace(",", "."));
  const after = Number(next.replace(",", "."));
  if (!Number.isFinite(before) || !Number.isFinite(after) || before === after)
    return label;
  return `${label} ${after > before ? "↑" : "↓"} ${next}`;
}

function downloadLink(value: string) {
  const url = new URL(value, window.location.href);
  if (url.origin !== window.location.origin) {
    throw new Error("Сервер вернул недопустимую ссылку для скачивания");
  }
  return url.href;
}

export function AdminExchange({
  canImport,
  user,
  busy,
  run,
}: {
  canImport: boolean;
  user: string;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
}) {
  const storageKey = `admin-xlsx:${user}`;
  const [review, setReview] = useState<Review>(() => {
    try {
      return (
        JSON.parse(localStorage.getItem(storageKey) || "null") ?? {
          filter: "all",
          query: "",
        }
      );
    } catch {
      return { filter: "all", query: "" };
    }
  });
  const [preview, setPreview] = useState<Preview>();
  const [file, setFile] = useState<File>();
  const [exported, setExported] = useState<Export>();
  const [confirming, setConfirming] = useState(false);
  const [activity, setActivity] = useState("");
  const [message, setMessage] = useState("");
  const [revisit, setRevisit] = useState(false);
  const [updatedKeys, setUpdatedKeys] = useState<string[]>([]);
  const resume = useRef(false);
  const activeRow = useRef<HTMLDetailsElement>(null);
  const result = useRef<HTMLHeadingElement>(null);
  const confirmation = useRef<HTMLHeadingElement>(null);

  function remember(next: Review) {
    setReview(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // The current review remains available while this tab is open.
    }
  }

  function operation(label: string, fn: () => Promise<void>) {
    setActivity(label);
    setMessage("");
    void run(async () => {
      try {
        await fn();
      } finally {
        setActivity("");
      }
    });
  }

  function restore(id: string) {
    operation("Загружаем сохранённый разбор…", async () => {
      setRevisit(true);
      setPreview(await awaitPreview(await api<Job>(path(id))));
    });
  }

  useEffect(() => {
    if (!canImport || resume.current || !review.id) return;
    resume.current = true;
    restore(review.id);
  }, [review.id, canImport]);

  useEffect(() => {
    if (revisit && preview) {
      (activeRow.current ?? result.current)?.scrollIntoView({
        block: "nearest",
      });
      setRevisit(false);
    }
  }, [preview, revisit]);

  useEffect(() => {
    if (confirming) confirmation.current?.focus();
  }, [confirming]);

  const rows = preview?.rows ?? [];
  const selected = new Set(preview?.selected);
  const counts = Object.fromEntries(
    statuses.map((status) => [
      status,
      new Set(
        rows
          .filter((row) => row.status === status)
          .map((row) => row.sku.trim() || row.key),
      ).size,
    ]),
  ) as Record<Status, number>;
  const selectedRows = rows.filter(
    (row) => actionable(row) && selected.has(row.key),
  );
  const visible = rows.filter(
    (row) =>
      (review.filter === "all" || row.status === review.filter) &&
      row.sku.toLowerCase().includes(review.query.trim().toLowerCase()),
  );
  const selectable = visible.filter(actionable);
  const allSelected =
    selectable.length > 0 && selectable.every((row) => selected.has(row.key));
  const eligible = rows.filter(actionable);
  const stockChanges = selectedRows.filter((row) =>
    row.changes.some((change) => stockFields.includes(change.field)),
  ).length;

  function mutate(action: "decisions" | "apply", keys?: string[]) {
    if (!preview) return;
    if (action === "decisions" && keys)
      setPreview({ ...preview, selected: keys });
    operation(
      action === "apply" ? "Применяем изменения…" : "Сохраняем выбор…",
      async () => {
        const url = path(preview.id);
        try {
          setPreview(
            await api<Preview>(
              `${url}/${action}`,
              action === "apply" ? "POST" : "PUT",
              {
                revision: preview.revision,
                ...(keys ? { selected: keys } : {}),
              },
            ),
          );
          setConfirming(false);
          setUpdatedKeys([]);
        } catch (error) {
          if (!(error instanceof APIError) || error.status !== 409) {
            setPreview(preview);
            throw error;
          }
          setConfirming(false);
          setMessage(
            "Сравнение устарело. Если обновление не загрузится, нажмите «Обновить разбор».",
          );
          setPreview(undefined);
          const refreshed = await api<Preview>(url);
          const previous = new Map(
            rows.map((row) => [row.key, JSON.stringify(row)]),
          );
          const freshSelection = new Set(refreshed.selected);
          const changed = refreshed.rows.filter(
            (row) =>
              previous.get(row.key) !== JSON.stringify(row) ||
              (selected.has(row.key) && !freshSelection.has(row.key)),
          );
          setPreview(refreshed);
          setUpdatedKeys(changed.map((row) => row.key));
          remember({
            ...review,
            row: changed[0]?.key,
            filter: "all",
            query: "",
          });
          setRevisit(true);
          setMessage(
            "Данные изменились. Проверьте обновлённый разбор и выбор перед применением.",
          );
        }
      },
    );
  }

  return (
    <section className="admin-exchange">
      <div className="admin-heading">
        <h1>Обмен каталогом через XLSX</h1>
      </div>
      <div className="admin-card exchange-panel">
        <button
          disabled={busy}
          onClick={() =>
            operation("Готовим две книги…", async () => {
              setExported(undefined);
              const books = await api<Export>("exchange/exports", "POST", {});
              setExported({
                ...books,
                tyre: downloadLink(books.tyre),
                wheel: downloadLink(books.wheel),
              });
            })
          }
        >
          <Download aria-hidden="true" size={17} /> Скачать товары в продаже
        </button>
        {exported?.requestedAt && (
          <p>
            Снимок на {new Date(exported.requestedAt).toLocaleString("ru-RU")}
          </p>
        )}
        {exported && (
          <ul>
            <li>
              <a href={exported.tyre} download="Каталог шин.xlsx">
                Скачать шины (.xlsx)
              </a>{" "}
              {exported.counts && `· ${exported.counts.tyre} поз.`}
            </li>
            <li>
              <a href={exported.wheel} download="Каталог Диски.xlsx">
                Скачать диски (.xlsx)
              </a>{" "}
              {exported.counts && `· ${exported.counts.wheel} поз.`}
            </li>
          </ul>
        )}
      </div>
      {canImport && (
        <form
          className="admin-card exchange-panel"
          onSubmit={(event) => {
            event.preventDefault();
            if (!file || busy) return;
            operation(`Загружаем и проверяем ${file.name}…`, async () => {
              const next = await api<Job>("exchange/imports", "POST", file);
              resume.current = true;
              setPreview(undefined);
              setConfirming(false);
              setUpdatedKeys([]);
              remember({
                id: next.id,
                file: file.name,
                filter: "all",
                query: "",
              });
              setPreview(await awaitPreview(next));
            });
          }}
        >
          <label>
            Полная книга одной категории
            <input
              type="file"
              accept=".xlsx"
              required
              disabled={busy}
              onChange={(event) => setFile(event.target.files?.[0])}
            />
          </label>
          <button className="admin-primary" disabled={busy || !file}>
            <Upload aria-hidden="true" size={17} /> Загрузить для проверки
          </button>
        </form>
      )}
      <div role="status">{activity || message}</div>
      {preview?.missingColumns?.length ? (
        <p role="status">
          Пропущены столбцы: {preview.missingColumns.join(", ")}. Для
          существующих товаров эти поля сохранят прежние значения.
        </p>
      ) : null}
      {canImport && !review.id && (
        <button
          disabled={busy}
          onClick={() =>
            operation("Ищем сохранённый разбор…", async () => {
              const { id } = await api<{ id: string }>("exchange/imports");
              if (!id) {
                setMessage("Незавершённых разборов нет.");
                return;
              }
              resume.current = true;
              remember({ id, filter: "all", query: "" });
              setPreview(await awaitPreview(await api<Job>(path(id))));
            })
          }
        >
          Продолжить последний разбор
        </button>
      )}
      {canImport && review.id && (
        <button disabled={busy} onClick={() => restore(review.id!)}>
          Обновить разбор
        </button>
      )}
      {preview && (
        <>
          <h2>Разбор книги{review.file && ` «${review.file}»`}</h2>
          <p>
            Лист{" "}
            {preview.kind === "tyre"
              ? "«Учёт шин»"
              : preview.kind === "wheel"
                ? "«Каталог дисков»"
                : preview.kind}
          </p>
          <h3 ref={result}>
            {preview.applied ? "Изменения применены" : "Строки сравнения"}
          </h3>
          <div
            className="exchange-filters"
            aria-label="Фильтр по статусу"
            role="group"
          >
            <button
              aria-pressed={review.filter === "all"}
              onClick={() => remember({ ...review, filter: "all" })}
            >
              Все строки ({rows.length})
            </button>
            {statuses.map((status) => (
              <button
                key={status}
                className={`exchange-${status}`}
                aria-pressed={review.filter === status}
                onClick={() => remember({ ...review, filter: status })}
              >
                {labels[status]} ({counts[status]})
              </button>
            ))}
          </div>
          <label>
            Поиск по артикулу
            <input
              type="search"
              value={review.query}
              onChange={(event) =>
                remember({ ...review, query: event.target.value })
              }
            />
          </label>
          {!preview.applied && !confirming && (
            <button
              className="exchange-select-all"
              disabled={busy || selectable.length === 0}
              onClick={() => {
                const next = new Set(selected);
                for (const row of selectable) {
                  if (allSelected) next.delete(row.key);
                  else next.add(row.key);
                }
                mutate("decisions", [...next]);
              }}
            >
              <span aria-hidden="true">{allSelected ? "−" : "✓"}</span>
              {allSelected ? "Снять все" : "Выделить все"}
            </button>
          )}
          <ul className="exchange-rows">
            {visible.map((row) => (
              <li
                className={`admin-card exchange-panel exchange-${row.status}`}
                key={row.key}
              >
                <details
                  open={review.row === row.key}
                  ref={review.row === row.key ? activeRow : undefined}
                >
                  <summary
                    onClick={(event) => {
                      event.preventDefault();
                      remember({
                        ...review,
                        row: review.row === row.key ? undefined : row.key,
                      });
                    }}
                  >
                    <span className="exchange-badge">{labels[row.status]}</span>{" "}
                    <span className="exchange-sku">
                      {row.sku || "Без артикула"}
                    </span>{" "}
                    {row.name}
                    {updatedKeys.includes(row.key) && " · Перепроверьте"}
                    {row.status === "update" && (
                      <span className="exchange-fields">
                        {row.changes.map((change) => (
                          <span key={change.field}>
                            {fieldSummary(change, preview.kind)}
                          </span>
                        ))}
                      </span>
                    )}
                  </summary>
                  {row.status !== "error" && row.message && (
                    <p>{row.message}</p>
                  )}

                  {row.changes.length > 0 && (
                    <dl
                      className={
                        row.status === "add"
                          ? "exchange-new-fields"
                          : "exchange-changes"
                      }
                    >
                      {row.changes.map((change, index) => (
                        <div key={index}>
                          <dt>{fieldLabel(change.field, preview.kind)}</dt>
                          {row.status !== "add" && (
                            <dd>
                              <strong>Сейчас в каталоге</strong>
                              {formatValue(change.before)}
                            </dd>
                          )}
                          <dd>
                            {row.status !== "add" && <strong>Из файла</strong>}
                            {formatValue(change.after)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </details>
                {row.status === "error" && row.message && <p>{row.message}</p>}
                {actionable(row) && (
                  <label className="admin-check">
                    <input
                      type="checkbox"
                      checked={selected.has(row.key)}
                      disabled={busy || preview.applied || confirming}
                      aria-label={`Выбрать изменение для ${row.sku || row.name}`}
                      onChange={(event) => {
                        if (event.target.checked) selected.add(row.key);
                        else selected.delete(row.key);
                        mutate("decisions", [...selected]);
                      }}
                    />
                    Выбрать
                  </label>
                )}
              </li>
            ))}
          </ul>
          {!visible.length && <p>Нет строк по этому фильтру.</p>}
          {(confirming || preview.applied) && (
            <section
              className="admin-card exchange-panel"
              aria-label="Итоги изменений"
            >
              <h3 ref={confirmation} tabIndex={-1}>
                {preview.applied
                  ? "Итоги применения"
                  : "Подтвердите выбранные изменения"}
              </h3>
              <ul>
                {(["add", "update", "disable"] as const).map((status) => (
                  <li key={status}>
                    {labels[status]} (
                    {selectedRows.filter((row) => row.status === status).length}
                    )
                  </li>
                ))}
                <li>Пропущено строк ({rows.length - selectedRows.length})</li>
                <li>Изменения запаса ({stockChanges})</li>
              </ul>
              {confirming && (
                <>
                  {preview.emptyBook &&
                    selectedRows.some((row) => row.status === "disable") && (
                      <p role="alert">
                        Книга без товарных строк. Подтвердите отключение
                        выбранных позиций ({selectedRows.length} из{" "}
                        {rows.length}).
                      </p>
                    )}
                  <button
                    className="admin-primary"
                    disabled={busy}
                    onClick={() => mutate("apply")}
                  >
                    Подтвердить применение
                  </button>{" "}
                  <button disabled={busy} onClick={() => setConfirming(false)}>
                    Отмена
                  </button>
                </>
              )}
            </section>
          )}
          {!preview.applied && !confirming && (
            <div className="admin-card exchange-panel exchange-footer">
              <span>
                Доступно для выбора {eligible.length - selectedRows.length} ·
                Выбрано {selectedRows.length} · Требует разбора {counts.error}
              </span>
              <button
                className="admin-primary"
                disabled={busy || !selectedRows.length}
                onClick={() => setConfirming(true)}
              >
                Проверить итоги
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
