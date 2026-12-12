export type Period = { from: string; to: string };
export type Mode = "all" | "sales" | "expenses";
export type Group = {
  day: string;
  channel: string;
  category: string;
  amount_rub: string;
  sales: number;
  quantity: number;
};
export type Expense = {
  id: string;
  day: string;
  category: string;
  amount_rub: number;
  comment: string;
  author: string;
  created_at: string;
  cancelled_at: string | null;
  cancelled_by: string;
  reason: string;
};
export type Point = Period & { sales: bigint; expenses: bigint };
export const categories: Record<string, string> = {
  purchase: "Закупка товара",
  shipping: "Доставка и логистика",
  rent: "Аренда",
  payroll: "Зарплата",
  advertising: "Реклама",
  fees: "Комиссии площадок",
  other: "Прочее",
};
export const rub = (value: bigint | number) =>
  value.toLocaleString("ru-RU") + " руб.";
export const dateLabel = (day: string) =>
  new Date(day).toLocaleDateString("ru-RU", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
export const today = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Irkutsk" }).format(
    new Date(),
  );
const shift = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
export function periods(now: string) {
  const monday = shift(now, -((new Date(now).getUTCDay() + 6) % 7));
  const month = now.slice(0, 8) + "01";
  const previous = shift(month, -1);
  return {
    Сегодня: { from: now, to: now },
    Вчера: { from: shift(now, -1), to: shift(now, -1) },
    "Эта неделя": { from: monday, to: now },
    "Прошлая неделя": { from: shift(monday, -7), to: shift(monday, -1) },
    "Этот месяц": { from: month, to: now },
    "Прошлый месяц": { from: previous.slice(0, 8) + "01", to: previous },
  };
}

export function summarize(
  groups: Group[],
  period: Period,
  mode: Mode,
  channel: string,
  category: string,
) {
  const daily = new Map<string, Point>();
  const byChannel = new Map<string, bigint>(),
    byCategory = new Map<string, bigint>();
  let sales = 0n,
    expenses = 0n,
    count = 0,
    quantity = 0;
  for (let day = period.from; day <= period.to; day = shift(day, 1)) {
    daily.set(day, { from: day, to: day, sales: 0n, expenses: 0n });
  }
  for (const g of groups) {
    const row = daily.get(g.day);
    if (!row) continue;
    const value = BigInt(g.amount_rub);
    if (
      g.channel &&
      mode !== "expenses" &&
      (!channel || g.channel === channel)
    ) {
      sales += value;
      count += g.sales;
      quantity += g.quantity;
      row.sales += value;
      byChannel.set(g.channel, (byChannel.get(g.channel) ?? 0n) + value);
    } else if (
      g.category &&
      mode !== "sales" &&
      (!category || g.category === category)
    ) {
      expenses += value;
      row.expenses += value;
      byCategory.set(g.category, (byCategory.get(g.category) ?? 0n) + value);
    }
  }
  const days = Array.from(daily.values());
  const monthly = days.length > 62;
  const months = new Map<string, Point>();
  if (monthly)
    for (const d of days) {
      const key = d.from.slice(0, 7);
      const last = months.get(key);
      if (last) {
        last.to = d.to;
        last.sales += d.sales;
        last.expenses += d.expenses;
      } else months.set(key, { ...d });
    }
  return {
    sales,
    expenses,
    count,
    quantity,
    byChannel,
    byCategory,
    days,
    monthly,
    points: monthly ? Array.from(months.values()) : days,
  };
}
