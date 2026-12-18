import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { api, APIError } from "./admin-api";
import { summarize, today, type Group, type Period } from "./finance-data";
import "./admin-calendar.css";

type Props = {
  day: string;
  select: (day: string) => void;
  revision: number;
  expired: () => void;
  openSales: (day: string) => void;
};
type TaskDay = { day: string; total: number; done: number };
type FinanceDay = { sales: bigint; expenses: bigint; count: number };
type Result<T> = { request: Period } & (
  { data: T; failed?: never } | { failed: true; data?: never }
);

const weekdays = [
  ["Пн", "Понедельник"],
  ["Вт", "Вторник"],
  ["Ср", "Среда"],
  ["Чт", "Четверг"],
  ["Пт", "Пятница"],
  ["Сб", "Суббота"],
  ["Вс", "Воскресенье"],
];
const arrowDays: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};
const monthFormat = new Intl.DateTimeFormat("ru-RU", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dayFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
const fullDateFormat = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "full",
  timeZone: "UTC",
});
const dayMs = 24 * 60 * 60 * 1000;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const firstDay = (day: string) => day.slice(0, 8) + "01";

function monthEnd(start: string) {
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return end;
}

function moveMonth(day: string, offset: number) {
  const start = new Date(firstDay(day));
  start.setUTCMonth(start.getUTCMonth() + offset);
  const max = monthEnd(isoDay(start)).getUTCDate();
  start.setUTCDate(Math.min(Number(day.slice(-2)), max));
  return isoDay(start);
}

function useIrkutskToday() {
  const [now, setNow] = useState(today);
  useEffect(() => {
    let timer: number;
    function update() {
      setNow(today());
      // Irkutsk uses UTC+8 year-round.
      const localTime = Date.now() + 8 * 60 * 60 * 1000;
      timer = window.setTimeout(update, dayMs - (localTime % dayMs));
    }
    update();
    return () => window.clearTimeout(timer);
  }, []);
  return now;
}

function financeDays(groups: Group[], period: Period) {
  const counts = new Map<string, number>();
  for (const group of groups) {
    counts.set(group.day, (counts.get(group.day) ?? 0) + group.sales);
  }
  const result = new Map<string, FinanceDay>();
  for (const entry of summarize(groups, period, "all", "", "").days) {
    const count = counts.get(entry.from);
    if (count !== undefined) {
      result.set(entry.from, {
        sales: entry.sales,
        expenses: entry.expenses,
        count,
      });
    }
  }
  return result;
}

const magnitude = (amount: bigint) => (amount < 0n ? -amount : amount);
const sign = (amount: bigint) => (amount < 0n ? "−" : "+");
const tone = (amount: bigint) =>
  amount < 0n ? "calendar-negative" : amount > 0n ? "calendar-positive" : "";
const rub = (value: bigint) => value.toLocaleString("ru-RU") + " ₽";
const exactBalance = (amount: bigint) =>
  amount === 0n ? rub(0n) : sign(amount) + " " + rub(magnitude(amount));

function ShortBalance({ amount }: { amount: bigint }) {
  if (amount === 0n) return <span className="calendar-amount">0</span>;
  const thousands = (magnitude(amount) + 500n) / 1000n;
  return (
    <span className={"calendar-amount " + tone(amount)}>
      {sign(amount)}
      <span className="calendar-sign-space"> </span>
      {thousands === 0n ? "<1к" : thousands + "к"}
    </span>
  );
}

function TaskRing({ done, total }: { done: number; total: number }) {
  if (total === 0) return null;
  if (done === total)
    return (
      <span className="calendar-ring calendar-ring-complete" aria-hidden="true">
        <Check strokeWidth={3} />
      </span>
    );
  return (
    <svg
      className={done ? "calendar-ring calendar-partial" : "calendar-ring"}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.5" className="calendar-ring-track" />
      {done > 0 && (
        <circle
          cx="8"
          cy="8"
          r="6.5"
          pathLength="1"
          strokeDasharray={`${done / total} 1`}
          transform="rotate(-90 8 8)"
          className="calendar-ring-arc"
        />
      )}
    </svg>
  );
}

export function AdminCalendar({
  day,
  select,
  revision,
  expired,
  openSales,
}: Props) {
  const now = useIrkutskToday();
  const heading = useId();
  const grid = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string>(null);
  const expireSession = useEffectEvent(expired);
  const [retry, setRetry] = useState(0);
  const [tasks, setTasks] = useState<Result<Map<string, TaskDay>>>();
  const [finance, setFinance] = useState<Result<Map<string, FinanceDay>>>();

  const from = firstDay(day);
  const start = new Date(from);
  const end = monthEnd(from);
  const to = isoDay(end);
  const month = monthFormat.format(start).replace(/\s*г\.$/, "");
  const request = useMemo(
    () => ({ from, to, revision, retry }),
    [from, to, revision, retry],
  );
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ from: request.from, to: request.to });
    function load<T>(promise: Promise<T>, save: (result: Result<T>) => void) {
      promise
        .then((data) => {
          if (!signal.aborted) save({ request, data });
        })
        .catch((error: unknown) => {
          if (signal.aborted) return;
          if (error instanceof APIError && error.status === 401) {
            controller.abort();
            expireSession();
          } else {
            save({ request, failed: true });
          }
        });
    }
    load(
      api<TaskDay[]>(
        "calendar?" + query,
        "GET",
        undefined,
        undefined,
        signal,
      ).then((days) => new Map(days.map((entry) => [entry.day, entry]))),
      setTasks,
    );
    load(
      api<Group[]>(
        "finance?" + query,
        "GET",
        undefined,
        undefined,
        signal,
      ).then((groups) => financeDays(groups, request)),
      setFinance,
    );
    return () => controller.abort();
  }, [request]);

  useLayoutEffect(() => {
    if (pendingFocus.current === day) {
      pendingFocus.current = null;
      grid.current
        ?.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)
        ?.focus();
    }
  }, [day]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, current: string) {
    const offset = arrowDays[event.key];
    if (!offset || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const target = isoDay(new Date(Date.parse(current) + offset * dayMs));
    pendingFocus.current = target;
    select(target);
  }

  const taskResult = tasks?.request === request ? tasks : undefined;
  const financeResult = finance?.request === request ? finance : undefined;
  const dailyTasks = taskResult?.data;
  const dailyFinances = financeResult?.data;
  const progress = dailyTasks?.get(day);
  const summary = dailyFinances?.get(day);
  const sales = summary?.sales ?? 0n;
  const expenses = summary?.expenses ?? 0n;
  const balance = sales - expenses;
  const failed = taskResult?.failed || financeResult?.failed;
  const leading = (start.getUTCDay() + 6) % 7;
  const weeks = Math.ceil((leading + end.getUTCDate()) / 7);

  return (
    <div className="admin-calendar">
      <div className="calendar-month">
        <div className="calendar-toolbar">
          <div className="calendar-navigation">
            <button
              type="button"
              aria-label="Предыдущий месяц"
              onClick={() => select(moveMonth(day, -1))}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <h2 id={heading}>{month[0].toUpperCase() + month.slice(1)}</h2>
            <button
              type="button"
              aria-label="Следующий месяц"
              onClick={() => select(moveMonth(day, 1))}
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="calendar-today">
            <span>Иркутск</span>
            <button type="button" onClick={() => select(today())}>
              Сегодня
            </button>
          </div>
        </div>
        <div role="grid" aria-labelledby={heading} ref={grid}>
          <div className="calendar-week calendar-weekdays" role="row">
            {weekdays.map(([short, full]) => (
              <span key={short} role="columnheader" aria-label={full}>
                {short}
              </span>
            ))}
          </div>
          {Array.from({ length: weeks }, (_, week) => (
            <div className="calendar-week" role="row" key={week}>
              {weekdays.map(([weekday], column) => {
                const date = week * 7 + column - leading + 1;
                if (date < 1 || date > end.getUTCDate()) {
                  return (
                    <div
                      key={weekday}
                      role="gridcell"
                      className="calendar-blank"
                    />
                  );
                }
                const cellDay =
                  from.slice(0, 8) + String(date).padStart(2, "0");
                const task = dailyTasks?.get(cellDay);
                const entry = dailyFinances?.get(cellDay);
                const amount = entry ? entry.sales - entry.expenses : 0n;
                const moneyLabel = entry
                  ? "Сальдо " + exactBalance(amount)
                  : dailyFinances
                    ? "Нет операций"
                    : "Сальдо недоступно";
                const taskLabel = dailyTasks
                  ? task?.total
                    ? `Выполнено ${task.done} из ${task.total}`
                    : "Нет дел"
                  : "Прогресс дел недоступен";
                const label = [
                  fullDateFormat.format(new Date(cellDay)),
                  moneyLabel,
                  taskLabel,
                ].join(" · ");
                const selected = cellDay === day;
                return (
                  <div key={weekday} role="gridcell" aria-selected={selected}>
                    <button
                      type="button"
                      className="calendar-day"
                      data-day={cellDay}
                      aria-label={label}
                      title={label}
                      aria-current={cellDay === now ? "date" : undefined}
                      tabIndex={selected ? 0 : -1}
                      onClick={() => select(cellDay)}
                      onKeyDown={(event) => navigate(event, cellDay)}
                    >
                      <span className="calendar-date">
                        <b>{date}</b>
                        {task && (
                          <TaskRing done={task.done} total={task.total} />
                        )}
                      </span>
                      {entry ? (
                        <ShortBalance amount={amount} />
                      ) : (
                        dailyFinances &&
                        cellDay <= now && (
                          <span className="calendar-amount calendar-muted">
                            —
                          </span>
                        )
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="calendar-legend">
          <b>Дела</b>
          <span>
            <TaskRing done={0} total={1} />
            Открыты
          </span>
          <span>
            <TaskRing done={1} total={2} />
            Часть готова
          </span>
          <span>
            <TaskRing done={1} total={1} />
            Всё готово
          </span>
        </div>
        {failed && (
          <div className="calendar-status">
            <div role="status">
              {taskResult?.failed && <p>Не удалось загрузить прогресс дел.</p>}
              {financeResult?.failed && (
                <p>Не удалось загрузить продажи и расходы.</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setRetry((value) => value + 1)}
            >
              Повторить загрузку
            </button>
          </div>
        )}
      </div>
      <div className="calendar-day-heading">
        <h2>
          {dayFormat.format(new Date(day))}
          {day === now && " · сегодня"}
        </h2>
        <span>
          {dailyTasks
            ? `Выполнено ${progress?.done ?? 0} из ${progress?.total ?? 0}`
            : taskResult?.failed
              ? "Прогресс недоступен"
              : "Загрузка прогресса…"}
        </span>
      </div>
      <div className="calendar-summary">
        <dl aria-busy={!financeResult}>
          <div>
            <dt>Продажи{dailyFinances && ` · ${summary?.count ?? 0}`}</dt>
            <dd>{dailyFinances ? rub(sales) : "—"}</dd>
          </div>
          <div>
            <dt>Расходы</dt>
            <dd>{dailyFinances ? rub(expenses) : "—"}</dd>
          </div>
          <div>
            <dt>Сальдо</dt>
            <dd className={tone(balance)}>
              {dailyFinances ? exactBalance(balance) : "—"}
            </dd>
          </div>
        </dl>
        <button type="button" onClick={() => openSales(day)}>
          Журнал продаж
        </button>
      </div>
    </div>
  );
}
