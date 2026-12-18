import { useState, type ReactNode } from "react";
import { CheckCircle2, Circle, Plus, RefreshCw, Search } from "lucide-react";
import { AdminCalendar } from "./admin-calendar";
import { BusinessEditor } from "./business-editor";
import {
  businessMessage,
  newTask,
  newDebt,
  saveEntry,
  useBusinessPage,
  type Task,
  type Debt,
  type TaskPage,
  type DebtPage,
} from "./business-data";
import { today, rub, dateLabel } from "./finance-data";
import "./admin-business.css";

type Controls = {
  revision: number;
  refresh: () => void;
  expired: () => void;
  edit: (entry: Task | Debt) => void;
  openRequest: (id: string) => void;
};
type View = "tasks" | "debts" | "calendar";
export type BusinessLocation = { view: View; day: string };
export function initialBusiness(): BusinessLocation {
  return { view: "tasks", day: today() };
}

function Contact({ value }: { value: string }) {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  if (
    /^\+?[\d\s().-]+$/.test(value) &&
    digits.length >= 5 &&
    digits.length <= 15
  ) {
    const number =
      digits.length === 11 && digits[0] === "8"
        ? "+7" + digits.slice(1)
        : value.startsWith("+")
          ? "+" + digits
          : digits;
    return <a href={"tel:" + number}>{value}</a>;
  }
  return <span>{value}</span>;
}

function Pager({
  offset,
  setOffset,
  more,
}: {
  offset: number;
  setOffset: (page: number) => void;
  more: boolean;
}) {
  if (!offset && !more) return null;
  return (
    <div className="admin-pagination">
      <button disabled={!offset} onClick={() => setOffset(offset - 25)}>
        ← Назад
      </button>
      <span>Страница {offset / 25 + 1}</span>
      <button disabled={!more} onClick={() => setOffset(offset + 25)}>
        Далее →
      </button>
    </div>
  );
}

function Feedback({ error, retry }: { error?: string; retry: () => void }) {
  return error ? (
    <div role="alert" className="admin-error">
      {error} <button onClick={retry}>Повторить</button>
    </div>
  ) : (
    <p role="status">Загрузка…</p>
  );
}

function TaskRow({ task, controls }: { task: Task; controls: Controls }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function toggle() {
    setSaving(true);
    try {
      await saveEntry({ ...task, done: !task.done });
      controls.refresh();
    } catch (err) {
      setError(businessMessage(err, controls.expired));
    } finally {
      setSaving(false);
    }
  }
  const overdue = task.day && !task.done && task.day < today();
  return (
    <li className="business-row" data-done={task.done}>
      <button
        className="task-check"
        aria-label={
          (task.done ? "Вернуть в работу" : "Выполнить") + " · " + task.title
        }
        disabled={saving}
        onClick={toggle}
      >
        {task.done ? <CheckCircle2 /> : <Circle />}
      </button>
      <div className="business-text">
        <button
          className="business-title"
          disabled={saving}
          onClick={() => controls.edit(task)}
        >
          {task.title}
        </button>
        <div className="business-meta">
          {task.person && <span>{task.person}</span>}
          <Contact value={task.contact} />
          {task.source && <span className="business-tag">{task.source}</span>}
        </div>
        {task.note && <p>{task.note}</p>}
        {error && (
          <div role="alert">
            {error} <button onClick={controls.refresh}>Обновить</button>
          </div>
        )}
      </div>
      <span className={overdue ? "business-late" : "business-date"}>
        {overdue && "Просрочено · "}
        {task.day
          ? task.day === today()
            ? "Сегодня"
            : dateLabel(task.day)
          : "Без даты"}
      </span>
    </li>
  );
}

function TaskList({
  day = "",
  status = "",
  query = "",
  controls,
  overdue = false,
}: {
  day?: string;
  status?: string;
  query?: string;
  controls: Controls;
  overdue?: boolean;
}) {
  const [offset, setOffset] = useState(0);
  const response = useBusinessPage<TaskPage>(
    "tasks",
    { day, status, offset: String(offset) },
    query,
    controls.revision,
    controls.expired,
  );
  const page = response?.data;
  if (!page)
    return <Feedback error={response?.error} retry={controls.refresh} />;
  if (overdue && !page.total) return null;
  const list = (
    <>
      <ul className="business-list">
        {page.items.map((task) => (
          <TaskRow key={task.id} task={task} controls={controls} />
        ))}
      </ul>
      {!page.items.length && (
        <p className="business-empty">
          {offset
            ? "На этой странице больше нет дел"
            : query
              ? "Дела не найдены"
              : day && day !== "undated"
                ? "На этот день дел нет"
                : "Здесь пока нет дел"}
        </p>
      )}
      <Pager offset={offset} setOffset={setOffset} more={page.has_more} />
    </>
  );
  return overdue ? (
    <details className="business-overdue">
      <summary>Просроченные дела · {page.total}</summary>
      {list}
    </details>
  ) : (
    list
  );
}

function DebtList({
  opened = "",
  due = "",
  status = "",
  query = "",
  controls,
}: {
  opened?: string;
  due?: string;
  status?: string;
  query?: string;
  controls: Controls;
}) {
  const [offset, setOffset] = useState(0);
  const result = useBusinessPage<DebtPage>(
    "debts",
    { opened_on: opened, due_on: due, status, offset: String(offset) },
    query,
    controls.revision,
    controls.expired,
  );
  const page = result?.data;
  if (!page) return <Feedback error={result?.error} retry={controls.refresh} />;
  return (
    <>
      {!opened && !due && (
        <div className="business-total">
          <span>
            Всего должны <strong>{rub(BigInt(page.total_rub))}</strong>
          </span>
          {(query || status) && (
            <span>
              По фильтру <strong>{rub(BigInt(page.filtered_rub))}</strong>
            </span>
          )}
        </div>
      )}
      <ul className="business-list">
        {page.items.map((debt) => {
          const late =
            debt.balance_rub > 0 && debt.due_on && debt.due_on < today();
          return (
            <li key={debt.id} className="business-row debt-row">
              <div className="business-text">
                <button
                  className="business-title"
                  onClick={() => controls.edit(debt)}
                >
                  {debt.debtor}
                </button>
                <div className="business-meta">
                  <span>От {dateLabel(debt.opened_on)}</span>
                  <Contact value={debt.contact} />
                </div>
                {debt.note && <p>{debt.note}</p>}
                {debt.balance_rub > 0 && (
                  <div className={late ? "business-late" : "business-date"}>
                    {late && "Просрочено · "}
                    {debt.due_on
                      ? "Вернуть до " + dateLabel(debt.due_on)
                      : "Без срока"}
                  </div>
                )}
                {debt.sale_cancelled && (
                  <strong className="business-late">
                    Продажа отменена · проверьте остаток
                  </strong>
                )}
                <div className="business-links">
                  {debt.request_id && (
                    <button
                      onClick={() => controls.openRequest(debt.request_id)}
                    >
                      Продажа № {debt.request_id.slice(0, 8)}
                    </button>
                  )}
                  <button onClick={() => controls.edit(newTask("", debt))}>
                    Создать дело
                  </button>
                </div>
              </div>
              <div className="business-balance">
                {(opened || due) && <small>Осталось сейчас</small>}
                {debt.balance_rub ? (
                  <strong>{rub(debt.balance_rub)}</strong>
                ) : (
                  <strong className="business-paid">Погашен</strong>
                )}
                <button onClick={() => controls.edit(debt)}>Изменить</button>
              </div>
            </li>
          );
        })}
      </ul>
      {!page.items.length && (
        <p className="business-empty">
          {offset
            ? "На этой странице больше нет долгов"
            : due
              ? "На этот день возвратов нет"
              : opened
                ? "Новых долгов за день нет"
                : "Долги не найдены"}
        </p>
      )}
      <Pager offset={offset} setOffset={setOffset} more={page.has_more} />
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="admin-card business-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Journal({
  view,
  controls,
}: {
  view: "tasks" | "debts";
  controls: Controls;
}) {
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const tasks = view === "tasks";
  const placeholder = tasks
    ? "Поиск по делу, контакту или товару"
    : "Поиск по должнику, контакту или товару";
  const options = tasks
    ? [
        ["", "Открытые"],
        ["undated", "Без даты"],
        ["done", "Выполненные"],
        ["all", "Все"],
      ]
    : [
        ["", "Все"],
        ["open", "Открытые"],
        ["paid", "Погашенные"],
      ];
  return (
    <>
      <div className="business-tools">
        <div className="business-search">
          <Search aria-hidden="true" size={18} />
          <input
            type="search"
            autoComplete="off"
            aria-label={placeholder}
            placeholder={placeholder}
            maxLength={200}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="admin-categories">
          {options.map(([value, label]) => (
            <button
              key={value}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="admin-card business-section" key={filter + ":" + query}>
        {tasks ? (
          <TaskList
            day={filter === "undated" ? filter : ""}
            status={filter === "all" ? "" : filter === "done" ? "done" : "open"}
            query={query.trim()}
            controls={controls}
          />
        ) : (
          <DebtList status={filter} query={query.trim()} controls={controls} />
        )}
      </div>
    </>
  );
}

type Props = {
  location: BusinessLocation;
  change: (location: BusinessLocation) => void;
  expired: () => void;
  openSales: (day: string) => void;
  openRequest: (id: string) => void;
};
export function AdminBusiness({
  location,
  change,
  expired,
  openSales,
  openRequest,
}: Props) {
  const { view, day } = location;
  const [editing, edit] = useState<Task | Debt>();
  const [revision, bump] = useState(0);
  const [notice, setNotice] = useState("");
  const refresh = () => bump((n) => n + 1);
  const controls = { refresh, expired, revision, edit, openRequest };
  function select(day: string) {
    change({ view: "calendar", day });
    setNotice("");
  }
  return (
    <section className="business" aria-label="Задачи">
      <div className="admin-heading">
        <h1>Задачи</h1>
        <div className="admin-heading-actions">
          <button
            className="admin-refresh"
            aria-label="Обновить задачи"
            onClick={refresh}
          >
            <RefreshCw size={18} />
          </button>
          <button
            className="admin-primary"
            onClick={() =>
              edit(
                view === "debts"
                  ? newDebt(today())
                  : newTask(view === "calendar" ? day : ""),
              )
            }
          >
            <Plus size={18} />
            {view === "debts" ? "Новый долг" : "Новое дело"}
          </button>
        </div>
      </div>
      <div className="business-tabs">
        {(["tasks", "debts", "calendar"] as const).map((v, i) => (
          <button
            key={v}
            aria-pressed={v === view}
            onClick={() => {
              setNotice("");
              change({ view: v, day });
            }}
          >
            {["Дела", "Долги", "Календарь"][i]}
          </button>
        ))}
      </div>
      {notice && (
        <p role="status" className="admin-notice">
          {notice}
        </p>
      )}
      {view === "calendar" ? (
        <>
          <AdminCalendar
            day={day}
            select={select}
            revision={revision}
            expired={expired}
            openSales={openSales}
          />
          <div key={day} className="business-day">
            <Section title="Дела">
              {day === today() && (
                <TaskList day="overdue" overdue controls={controls} />
              )}
              <TaskList day={day} controls={controls} />
            </Section>
            <Section title="Возникли долги">
              <DebtList opened={day} controls={controls} />
            </Section>
            <Section title="Обещали вернуть">
              <DebtList due={day} status="open" controls={controls} />
            </Section>
          </div>
        </>
      ) : (
        <Journal view={view} key={view} controls={controls} />
      )}
      {editing && (
        <BusinessEditor
          entry={editing}
          close={() => edit(undefined)}
          saved={(entry) => {
            edit(undefined);
            refresh();
            setNotice("title" in entry ? "Дело сохранено" : "Долг сохранён");
          }}
          expired={expired}
        />
      )}
    </section>
  );
}

type Sale = {
  id: string;
  sold_at: string | null;
  status: string;
  customer_name: string;
  phone: string;
  total_rub: number;
  items: { name: string; quantity: number; unit_label?: string }[];
};
export function SaleDebt({
  sale,
  expired,
}: {
  sale: Sale;
  expired: () => void;
}) {
  const [revision, bump] = useState(0);
  const [editing, edit] = useState<Debt>();
  const result = useBusinessPage<DebtPage>(
    "debts",
    { request_id: sale.id },
    "",
    revision,
    expired,
  );
  if (!result?.data)
    return <Feedback error={result?.error} retry={() => bump((n) => n + 1)} />;
  function closeEditor() {
    edit(undefined);
    bump((n) => n + 1);
  }
  const existing = result.data.items[0];
  if (!existing && (!sale.sold_at || sale.status !== "delivered")) return null;
  function open() {
    if (existing) {
      edit(existing);
      return;
    }
    const day = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Irkutsk",
    }).format(new Date(sale.sold_at!));
    edit({
      ...newDebt(day),
      request_id: sale.id,
      sale_total_rub: sale.total_rub,
      debtor: sale.customer_name,
      contact: sale.phone,
      note: sale.items
        .map((i) => i.name + " × " + i.quantity + " " + (i.unit_label || "шт."))
        .join(", ")
        .slice(0, 2000),
    });
  }
  return (
    <div className="business-sale">
      <button onClick={open}>
        {existing ? "Открыть долг" : "Записать долг"}
      </button>
      {existing && (
        <strong>
          {existing.balance_rub
            ? "Осталось " + rub(existing.balance_rub)
            : "Погашен"}
        </strong>
      )}
      {editing && (
        <BusinessEditor
          entry={editing}
          close={closeEditor}
          saved={closeEditor}
          expired={expired}
        />
      )}
    </div>
  );
}
