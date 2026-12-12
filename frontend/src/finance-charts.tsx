import { useEffect, useRef, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { channels } from "./admin-sale";
import {
  categories,
  dateLabel,
  rub,
  summarize,
  type Mode,
  type Point,
  type Period,
} from "./finance-data";

type Summary = ReturnType<typeof summarize>;
type Drill = (period: Period, filter: string) => void;
const compact = new Intl.NumberFormat("ru-RU", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const moment = (p: Point) =>
  p.from === p.to
    ? dateLabel(p.from)
    : dateLabel(p.from) + " – " + dateLabel(p.to);
const shortDate = (d: string, monthly: boolean) =>
  new Date(d).toLocaleDateString("ru-RU", {
    timeZone: "UTC",
    ...(monthly ? { month: "short" } : { day: "numeric", month: "numeric" }),
  });

function Trend({
  data,
  mode,
  sales,
  expenses,
}: {
  data: Summary;
  mode: Mode;
  sales: (p: Period) => void;
  expenses: (p: Period) => void;
}) {
  const { points, monthly } = data;
  const [selected, select] = useState(() =>
    Math.max(
      0,
      points.reduce(
        (last, p, i) => (p.sales > 0n || p.expenses > 0n ? i : last),
        points.length - 1,
      ),
    ),
  );
  const [hover, setHover] = useState<number>();
  const plot = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(7);
  useEffect(() => {
    const el = plot.current!;
    const observer = new ResizeObserver(([entry]) =>
      setSize(
        Math.max(1, Math.floor(entry.contentRect.width / (monthly ? 60 : 38))),
      ),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [monthly]);
  const current = hover ?? selected;
  const active = points[current];
  // Align pages to the end so the newest dates fill the available width.
  const end =
    points.length - Math.floor((points.length - 1 - selected) / size) * size;
  const start = Math.max(0, end - size);
  const visible = points.slice(start, end);
  const peak = Math.max(
    1,
    ...points.flatMap((p) => [Number(p.sales), Number(p.expenses)]),
  );
  const unit = 10 ** Math.floor(Math.log10(peak / 4));
  const step = Math.max(1, Math.ceil(peak / 4 / unit) * unit);
  const height = (n: bigint) =>
    n === 0n ? "0" : "max(3px," + (Number(n) * 25) / step + "%)";
  const showSales = mode !== "expenses",
    showExpenses = mode !== "sales";
  const page = (n: number) => {
    setHover(undefined);
    select(n < 0 ? start - 1 : end);
  };
  return (
    <section className="admin-card fin-trend">
      <div className="fin-row">
        <h2>Динамика по {monthly ? "месяцам" : "дням"}</h2>
        <div className="fin-legend">
          {showSales && <span>Выручка</span>}
          {showExpenses && <span className="out">Расходы</span>}
        </div>
        {points.length > size && (
          <div className="fin-arrows">
            <button
              aria-label="Предыдущие даты"
              disabled={start === 0}
              onClick={() => page(-1)}
            >
              <ChevronLeft />
            </button>
            <span>
              {shortDate(visible[0].from, monthly)} –{" "}
              {shortDate(visible[visible.length - 1].to, monthly)}
            </span>
            <button
              aria-label="Следующие даты"
              disabled={end === points.length}
              onClick={() => page(1)}
            >
              <ChevronRight />
            </button>
          </div>
        )}
      </div>
      <div className="fin-plot">
        <div className="fin-scale" aria-hidden="true">
          {[4, 3, 2, 1, 0].map((n) => (
            <span key={n}>{compact.format(n * step)}</span>
          ))}
        </div>
        <div
          ref={plot}
          className="fin-bars"
          onMouseLeave={() => setHover(undefined)}
        >
          {visible.map((p, i) => {
            const index = start + i;
            const label =
              moment(p) +
              (showSales ? ", выручка " + rub(p.sales) : "") +
              (showExpenses ? ", расходы " + rub(p.expenses) : "");
            return (
              <button
                key={p.from}
                aria-label={label}
                aria-pressed={selected === index}
                data-highlight={current === index}
                onMouseEnter={() => setHover(index)}
                onFocus={() => {
                  setHover(undefined);
                  select(index);
                }}
                onClick={() => {
                  setHover(undefined);
                  select(index);
                }}
              >
                {showSales && <i style={{ height: height(p.sales) }} />}
                {showExpenses && (
                  <i className="out" style={{ height: height(p.expenses) }} />
                )}
                <span>{shortDate(p.from, monthly)}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="fin-readout">
        <b>{moment(active)}</b>
        {showSales && (
          <button onClick={() => sales(active)}>
            Выручка <strong className="fin-green">{rub(active.sales)}</strong>
            <ChevronRight />
          </button>
        )}
        {showExpenses && (
          <button onClick={() => expenses(active)}>
            Расходы <strong className="fin-red">{rub(active.expenses)}</strong>
            <ChevronRight />
          </button>
        )}
        {mode === "all" && (
          <span>
            Разница <strong>{rub(active.sales - active.expenses)}</strong>
          </span>
        )}
      </div>
    </section>
  );
}

function Breakdown({
  title,
  rows,
  labels,
  open,
  out = false,
}: {
  title: string;
  rows: Map<string, bigint>;
  labels: Record<string, string>;
  open: (key: string) => void;
  out?: boolean;
}) {
  const sorted = Array.from(rows).sort((a, b) => Number(b[1] - a[1]));
  const total = sorted.reduce((s, [, v]) => s + v, 0n);
  return (
    <section className={"admin-card fin-breakdown" + (out ? " out" : "")}>
      <h2>{title}</h2>
      {sorted.length === 0 ? (
        <p>За этот период нет {out ? "расходов" : "продаж"}</p>
      ) : (
        sorted.map(([key, v]) => {
          const percent =
            total === 0n ? 0 : Number((v * 1000n + total / 2n) / total) / 10;
          return (
            <button key={key} onClick={() => open(key)}>
              <span>{labels[key]}</span>
              <small>{percent.toLocaleString("ru-RU")}%</small>
              <strong>{rub(v)}</strong>
              <ChevronRight />
              <span className="fin-track">
                <i style={{ width: percent + "%" }} />
              </span>
            </button>
          );
        })
      )}
    </section>
  );
}

export function FinanceCharts({
  data,
  period,
  mode,
  channel,
  category,
  openSales,
  openExpenses,
}: {
  data: Summary;
  period: Period;
  mode: Mode;
  channel: string;
  category: string;
  openSales: Drill;
  openExpenses: Drill;
}) {
  const showSales = mode !== "expenses",
    showExpenses = mode !== "sales";
  const diff = data.sales - data.expenses;
  const sales = (p: Period) => openSales(p, channel);
  const expenses = (p: Period) => openExpenses(p, category);
  return (
    <>
      <div className="fin-metrics">
        {showSales && (
          <button className="admin-card" onClick={() => sales(period)}>
            <ArrowDownLeft />
            <span>Выручка</span>
            <strong className="fin-green">{rub(data.sales)}</strong>
          </button>
        )}
        {showExpenses && (
          <button className="admin-card" onClick={() => expenses(period)}>
            <ArrowUpRight />
            <span>Расходы</span>
            <strong className="fin-red">{rub(data.expenses)}</strong>
          </button>
        )}
        {mode === "all" && (
          <div className="admin-card">
            <ChartNoAxesCombined />
            <span>Разница</span>
            <strong className={diff < 0n ? "fin-red" : ""}>
              {diff > 0n ? "+" : ""}
              {rub(diff)}
            </strong>
          </div>
        )}
      </div>
      {showSales && (
        <div className="fin-stats">
          <span>
            Сделок <b>{data.count}</b>
          </span>
          <span>
            Продано позиций <b>{data.quantity.toLocaleString("ru-RU")}</b>
          </span>
          <span>
            Средний чек{" "}
            <b>
              {data.count
                ? rub(
                    (data.sales + BigInt(Math.floor(data.count / 2))) /
                      BigInt(data.count),
                  )
                : "—"}
            </b>
          </span>
        </div>
      )}
      {data.byChannel.size || data.byCategory.size ? (
        <Trend data={data} mode={mode} sales={sales} expenses={expenses} />
      ) : (
        <p className="admin-card fin-empty">
          За выбранный период нет{" "}
          {mode === "sales"
            ? "завершённых продаж"
            : mode === "expenses"
              ? "расходов"
              : "операций"}
        </p>
      )}
      <div className="fin-split">
        {showSales && (
          <Breakdown
            title="Выручка по каналам"
            rows={data.byChannel}
            labels={channels}
            open={(key) => openSales(period, key)}
          />
        )}
        {showExpenses && (
          <Breakdown
            title="Расходы по категориям"
            rows={data.byCategory}
            labels={categories}
            open={(key) => openExpenses(period, key)}
            out
          />
        )}
      </div>
      <details className="admin-card fin-days">
        <summary>По дням</summary>
        <div className="admin-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Дата</th>
                {showSales && <th>Выручка</th>}
                {showExpenses && <th>Расходы</th>}
                {mode === "all" && <th>Разница</th>}
              </tr>
            </thead>
            <tbody>
              {[...data.days].reverse().map((d) => (
                <tr key={d.from}>
                  <td>{dateLabel(d.from)}</td>
                  {showSales && (
                    <td>
                      <button onClick={() => sales(d)}>{rub(d.sales)}</button>
                    </td>
                  )}
                  {showExpenses && (
                    <td>
                      <button onClick={() => expenses(d)}>
                        {rub(d.expenses)}
                      </button>
                    </td>
                  )}
                  {mode === "all" && (
                    <td className={d.sales < d.expenses ? "fin-red" : ""}>
                      {rub(d.sales - d.expenses)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
