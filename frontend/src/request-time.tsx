import { useEffect, useState } from "react";

const relative = new Intl.RelativeTimeFormat("ru-RU");
const units = [
  ["day", 86400000],
  ["hour", 3600000],
  ["minute", 60000],
  ["second", 1000],
] as const;

export function RequestTime({ value }: { value: string }) {
  const [now, setNow] = useState(Date.now);
  const timestamp = Date.parse(value);
  const elapsed = Math.max(0, now - timestamp);
  const [unit, step] = units.find(([, size]) => elapsed >= size) ?? units[3];
  useEffect(() => {
    if (!Number.isFinite(timestamp)) return;
    const delay = step - (Math.max(0, Date.now() - timestamp) % step);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [timestamp, step, now]);
  if (!Number.isFinite(timestamp)) return <>—</>;
  return (
    <time dateTime={value}>
      {new Date(timestamp).toLocaleString("ru-RU", {
        timeZone: "Asia/Irkutsk",
      })}{" "}
      ({relative.format(-Math.floor(elapsed / step), unit)})
    </time>
  );
}
