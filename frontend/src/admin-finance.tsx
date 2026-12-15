import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { CalendarDays, Download, Plus, RefreshCw, X } from "lucide-react";
import { api, APIError } from "./admin-api";
import type { Session } from "./admin-settings";
import { channels, SaleDialog } from "./admin-sale";
import { FinanceCharts } from "./finance-charts";
import {
  categories,
  dateLabel,
  periods,
  rub,
  summarize,
  today,
  type Expense,
  type Group,
  type Mode,
  type Period,
} from "./finance-data";
import "./admin-finance.css";

const modes = { all: "Всё", sales: "Продажи", expenses: "Расходы" };
const options = (names: Record<string, string>) =>
  Object.entries(names).map(([key, label]) => (
    <option key={key} value={key}>
      {label}
    </option>
  ));
const message = (e: unknown) =>
  e instanceof APIError
    ? e.message
    : "Нет ответа от сервера. Проверьте соединение и повторите запрос.";
type Page = { items: Expense[]; has_more: boolean };
type Journal = {
  category: string;
  author: string;
  status: string;
  offset: number;
};
const emptyJournal: Journal = {
  category: "",
  author: "",
  status: "",
  offset: 0,
};
export function initialFinance() {
  return {
    period: periods(today())["Этот месяц"],
    preset: "Этот месяц",
    channel: "",
    category: "",
    mode: "all" as Mode,
  };
}
type Filters = ReturnType<typeof initialFinance>;
type Props = {
  session: Session;
  filters: Filters;
  change: (next: Filters) => void;
  openSales: (period: Period, channel: string) => void;
  expired: () => void;
};

function Modal({
  title,
  close,
  children,
  busy = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      className="account-dialog"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="account-row">
        <h2>{title}</h2>
        <button disabled={busy} aria-label="Закрыть окно" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function ExpenseDialog({
  expense,
  close,
  saved,
  expired,
}: {
  expense: Expense | null;
  close: () => void;
  saved: (day: string) => void;
  expired: () => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    const day = String(form.get("day"));
    setBusy(true);
    try {
      if (expense)
        await api("expenses/" + expense.id + "/cancel", "POST", {
          reason: form.get("reason"),
        });
      else
        await api("expenses", "POST", {
          id,
          day,
          amount_rub: Number(form.get("amount")),
          comment: form.get("comment"),
          category: form.get("category"),
        });
      saved(expense?.day ?? day);
    } catch (err) {
      if (err instanceof APIError && err.status === 401) expired();
      else setError(message(err));
      setBusy(false);
    }
  }
  return (
    <Modal
      title={expense ? "Отмена расхода" : "Новый расход"}
      close={close}
      busy={busy}
    >
      <form onSubmit={submit}>
        <fieldset disabled={busy}>
          {expense ? (
            <>
              <p>
                {dateLabel(expense.day)} · {categories[expense.category]} ·{" "}
                <b>{rub(expense.amount_rub)}</b>
              </p>
              <p>
                Сумма будет исключена из итогов. Запись останется в журнале.
              </p>
              <label>
                Причина отмены
                <textarea autoFocus required maxLength={500} name="reason" />
              </label>
            </>
          ) : (
            <>
              <label>
                Сумма, руб.
                <input
                  autoFocus
                  name="amount"
                  type="number"
                  min="1"
                  max={Number.MAX_SAFE_INTEGER}
                  inputMode="numeric"
                  step="1"
                  placeholder="0"
                  required
                />
              </label>
              <label>
                Категория
                <select required name="category" defaultValue="">
                  <option disabled value="">
                    Выберите категорию
                  </option>
                  {options(categories)}
                </select>
              </label>
              <label>
                Дата расхода
                <input
                  required
                  name="day"
                  type="date"
                  defaultValue={today()}
                  max={today()}
                />
              </label>
              <label>
                Комментарий
                <textarea
                  name="comment"
                  placeholder="За что заплатили"
                  maxLength={1000}
                />
              </label>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button className="admin-primary">
            {busy
              ? "Сохраняем…"
              : expense
                ? "Подтвердить отмену"
                : "Записать расход"}
          </button>
        </fieldset>
      </form>
    </Modal>
  );
}

function Ledger({
  page,
  session,
  cancel,
  move,
  offset,
}: {
  page: Page;
  session: Session;
  cancel: (e: Expense) => void;
  move: (n: number) => void;
  offset: number;
}) {
  return (
    <>
      <div className="admin-card fin-list">
        {page.items.length === 0 && (
          <p className="fin-empty">Расходов по выбранным условиям нет</p>
        )}
        {page.items.map((e) => (
          <article key={e.id}>
            <div>
              <b>{categories[e.category]}</b>
              <div>
                {dateLabel(e.day)} · {e.author}
              </div>
            </div>
            <strong className={e.cancelled_at ? "fin-void" : "fin-red"}>
              {rub(e.amount_rub)}
            </strong>
            <div>
              {e.comment || "Без комментария"}
              {e.cancelled_at && (
                <div className="fin-void-note">
                  Отменено · {e.cancelled_by} ·{" "}
                  {new Date(e.cancelled_at).toLocaleString("ru-RU", {
                    timeZone: "Asia/Irkutsk",
                  })}{" "}
                  · {e.reason}
                </div>
              )}
            </div>
            {!e.cancelled_at &&
              (session.role === "admin" || session.username === e.author) && (
                <button onClick={() => cancel(e)}>Отменить расход</button>
              )}
          </article>
        ))}
      </div>
      {(offset > 0 || page.has_more) && (
        <div className="admin-pagination">
          <button disabled={!offset} onClick={() => move(offset - 25)}>
            Назад
          </button>
          <span>Страница {offset / 25 + 1}</span>
          <button disabled={!page.has_more} onClick={() => move(offset + 25)}>
            Далее
          </button>
        </div>
      )}
    </>
  );
}

export function AdminFinance({
  session,
  filters,
  change,
  openSales,
  expired,
}: Props) {
  const { period, mode, category, channel, preset } = filters;
  const [journal, setJournal] = useState<Journal | null>(null);
  const [overviewRange, setOverviewRange] = useState<Filters>();
  const [selling, setSelling] = useState(false);
  const [dialog, setDialog] = useState<Expense | null>();
  const [advanced, setAdvanced] = useState(false);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<{
    key: string;
    groups?: Group[];
    page?: Page;
  }>();
  const [rangeError, setRangeError] = useState("");
  const now = today();
  const ranges = periods(now);
  const params = new URLSearchParams({
    ...period,
    ...(journal ? { ...journal, offset: String(journal.offset) } : {}),
  });
  const url = (journal ? "expenses?" : "finance?") + params;
  const key = url + "#" + revision;
  const latestExpiry = useRef(expired);
  latestExpiry.current = expired;
  useEffect(() => {
    let active = true;
    setError("");
    const task = journal
      ? api<Page>(url).then((page) => ({ page, key }))
      : api<Group[]>(url).then((groups) => ({ groups, key }));
    task
      .then((data) => {
        if (active) setResult(data);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof APIError && err.status === 401)
          latestExpiry.current();
        else {
          setResult(undefined);
          setError(message(err));
        }
      });
    return () => {
      active = false;
    };
  }, [key, url]);
  const current = result?.key === key ? result : undefined;
  function range(next: Period, name = "") {
    setOverviewRange(undefined);
    change({ ...filters, period: next, preset: name });
    if (journal) setJournal({ ...journal, offset: 0 });
    setNotice("");
  }
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const from = String(form.get("from")),
      to = String(form.get("to"));
    if (from > to || Date.parse(to) - Date.parse(from) >= 366 * 86400000) {
      setRangeError("Выберите период от 1 до 366 дней");
      return;
    }
    const category = String(form.get("category") ?? "");
    const channel = String(form.get("channel") ?? "");
    change({
      ...filters,
      period: { from, to },
      preset: "",
      ...(!journal ? { channel, category } : {}),
    });
    if (journal)
      setJournal({
        offset: 0,
        category,
        status: String(form.get("status")),
        author: String(form.get("author")).trim(),
      });
    setAdvanced(false);
    setNotice("");
  }
  function openExpenses(p: Period, category: string) {
    if (p.from !== period.from || p.to !== period.to)
      range({ from: p.from, to: p.to });
    setOverviewRange(filters);
    setJournal({ ...emptyJournal, category, status: "active" });
    window.scrollTo(0, 0);
  }
  const reset = () => {
    setOverviewRange(undefined);
    change(initialFinance());
    if (journal) setJournal(emptyJournal);
    setNotice("");
  };
  const tags = journal
    ? [
        categories[journal.category],
        journal.author,
        journal.status === "active"
          ? "Действующие"
          : journal.status === "cancelled"
            ? "Отменённые"
            : "",
      ]
    : [
        mode !== "expenses" && channels[channel],
        mode !== "sales" && categories[category],
      ];
  return (
    <section className="finance" aria-label="Финансы">
      <div className="admin-heading">
        <div>
          <h1>Финансы</h1>
          <p>
            {dateLabel(period.from)}
            {period.to !== period.from && " — " + dateLabel(period.to)} ·
            Иркутск
          </p>
        </div>
        <div className="admin-heading-actions">
          <button
            aria-label="Обновить финансы"
            className="admin-refresh"
            title="Обновить финансы"
            onClick={() => {
              if (preset) range(ranges[preset as keyof typeof ranges], preset);
              refresh((n) => n + 1);
            }}
          >
            <RefreshCw />
          </button>
          {/* TODO: выгрузка отчёта XLSX с текущими фильтрами. */}
          <button disabled title="Выгрузка появится позже">
            <Download /> XLSX
          </button>
          <button className="sell" onClick={() => setSelling(true)}>
            <Plus />
            Добавить доход
          </button>
          <button className="admin-primary" onClick={() => setDialog(null)}>
            <Plus />
            Добавить расход
          </button>
        </div>
      </div>
      <div className="fin-row">
        <div className="fin-tabs">
          <button
            aria-pressed={!journal}
            onClick={() => {
              if (overviewRange) change(overviewRange);
              setOverviewRange(undefined);
              setJournal(null);
              setNotice("");
            }}
          >
            Обзор
          </button>
          <button
            aria-pressed={!!journal}
            onClick={() => setJournal(journal ?? emptyJournal)}
          >
            Журнал расходов
          </button>
        </div>
        {!journal && (
          <div role="group" aria-label="Показатели" className="fin-mode">
            {Object.entries(modes).map(([value, label]) => (
              <button
                key={value}
                aria-pressed={mode === value}
                onClick={() => change({ ...filters, mode: value as Mode })}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="fin-filters">
        {Object.entries(ranges).map(([name, p]) => (
          <button
            key={name}
            className={name === "Прошлый месяц" ? "previous-month" : undefined}
            aria-pressed={preset === name}
            onClick={() => range(p, name)}
          >
            {name}
          </button>
        ))}
        <button
          aria-pressed={!preset || tags.some(Boolean)}
          onClick={() => {
            setRangeError("");
            setAdvanced(true);
          }}
        >
          <CalendarDays />
          Фильтры
        </button>
      </div>
      {(!preset || tags.some(Boolean) || (!journal && mode !== "all")) && (
        <div className="fin-active">
          {tags.filter(Boolean).join(" · ")}{" "}
          {!journal && mode === "all" && (channel || category) && (
            <small>
              Канал фильтрует только выручку, категория — только расходы.
            </small>
          )}
          <button onClick={reset}>Сбросить фильтры</button>
        </div>
      )}
      {advanced && (
        <Modal title="Расширенные фильтры" close={() => setAdvanced(false)}>
          <form onSubmit={apply}>
            <div className="sale-fields">
              <label>
                Дата начала
                <input
                  name="from"
                  type="date"
                  required
                  max={now}
                  defaultValue={period.from}
                />
              </label>
              <label>
                Дата окончания
                <input
                  name="to"
                  type="date"
                  required
                  max={now}
                  defaultValue={period.to}
                />
              </label>
            </div>
            {!journal && mode !== "expenses" && (
              <label>
                Канал продаж
                <select name="channel" defaultValue={channel}>
                  <option value="">Все каналы</option>
                  {options(channels)}
                </select>
              </label>
            )}
            {(journal || mode !== "sales") && (
              <label>
                Категория расхода
                <select
                  name="category"
                  defaultValue={journal?.category ?? category}
                >
                  <option value="">Все категории</option>
                  {options(categories)}
                </select>
              </label>
            )}
            {journal && (
              <>
                <label>
                  Автор расхода
                  <input
                    name="author"
                    maxLength={80}
                    placeholder="Логин сотрудника"
                    defaultValue={journal.author}
                  />
                </label>
                <label>
                  Статус расхода
                  <select name="status" defaultValue={journal.status}>
                    <option value="">Все статусы</option>
                    <option value="active">Действующие</option>
                    <option value="cancelled">Отменённые</option>
                  </select>
                </label>
              </>
            )}
            {rangeError && <p role="alert">{rangeError}</p>}
            <button className="admin-primary">Применить фильтры</button>
          </form>
        </Modal>
      )}
      {dialog !== undefined && (
        <ExpenseDialog
          expense={dialog}
          expired={expired}
          close={() => setDialog(undefined)}
          saved={(day) => {
            setDialog(undefined);
            if (!dialog) {
              if (journal) {
                if (day < period.from || day > period.to)
                  range({ from: day, to: day });
                setJournal(emptyJournal);
              } else
                change({
                  ...filters,
                  ...(day < period.from || day > period.to
                    ? { period: { from: day, to: day }, preset: "" }
                    : {}),
                  category: "",
                  mode: mode === "sales" ? "all" : mode,
                });
            }
            setNotice(dialog ? "Расход отменён" : "Расход записан");
            refresh((n) => n + 1);
          }}
        />
      )}
      {selling && (
        <SaleDialog
          initial={null}
          startWithoutStock
          close={() => setSelling(false)}
          done={(_, textDay) => {
            const day = textDay ?? today();
            setSelling(false);
            setOverviewRange(undefined);
            setJournal(null);
            change({
              ...filters,
              ...(day < period.from || day > period.to
                ? { period: { from: day, to: day }, preset: "" }
                : {}),
              channel: "",
              mode: mode === "expenses" ? "all" : mode,
            });
            setNotice(
              textDay
                ? "Доход записан без списания."
                : "Продажа оформлена. Товары списаны.",
            );
            refresh((n) => n + 1);
          }}
        />
      )}
      {notice && (
        <div role="status" className="admin-notice">
          {notice}
        </div>
      )}
      {error ? (
        <p role="alert" className="admin-error">
          {error}
        </p>
      ) : !current ? (
        <p role="status">Загрузка…</p>
      ) : journal && current.page ? (
        <Ledger
          page={current.page}
          session={session}
          offset={journal.offset}
          move={(offset) => setJournal({ ...journal, offset })}
          cancel={setDialog}
        />
      ) : (
        current.groups && (
          <FinanceCharts
            key={key + mode + channel + category}
            data={summarize(current.groups, period, mode, channel, category)}
            period={period}
            mode={mode}
            channel={channel}
            category={category}
            openSales={openSales}
            openExpenses={openExpenses}
          />
        )
      )}
    </section>
  );
}
