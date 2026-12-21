import { useEffect, useEffectEvent, useState } from "react";
import { Monitor, Smartphone, Tablet, Package, Tag } from "lucide-react";
import { api, APIError } from "./admin-api";
import type { Session } from "./admin-settings";

export function useSessionActivity(
  session: Session,
  signOut: (message: string) => void,
) {
  const [unread, setUnread] = useState(session.unread);
  const expire = useEffectEvent(() =>
    signOut("Сеанс завершён. Войдите заново."),
  );
  useEffect(() => {
    if (!session.session_id) return;
    let disposed = false,
      checking = false,
      pendingActivity = false;
    const controller = new AbortController();
    let lastSent = -Infinity;
    let deadline = Date.now() + session.remaining_seconds * 1000;
    let timer: number;
    function schedule() {
      clearTimeout(timer);
      const delay = deadline - Date.now();
      timer = window.setTimeout(
        () => {
          if (Date.now() >= deadline) {
            expire();
            return;
          }
          if (document.hidden) schedule();
          else void check(false);
        },
        Math.max(0, Math.min(60000, delay)),
      );
    }
    async function check(activity: boolean) {
      if (disposed || document.hidden) return;
      if (checking) {
        pendingActivity ||= activity;
        return;
      }
      if (Date.now() >= deadline) {
        expire();
        return;
      }
      checking = true;
      const start = Date.now();
      if (activity) lastSent = start;
      try {
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(Math.min(10000, deadline - start)),
        ]);
        const next = await api<Session>(
          activity ? "session/activity" : "session",
          activity ? "POST" : "GET",
          activity ? {} : undefined,
          undefined,
          signal,
        );
        if (disposed) return;
        if (
          next.session_id !== session.session_id ||
          next.username !== session.username ||
          next.remaining_seconds <= 0
        ) {
          expire();
          return;
        }
        deadline = start + next.remaining_seconds * 1000;
        setUnread(next.unread);
      } catch (e) {
        if (!disposed && e instanceof APIError && e.status === 401) expire();
      } finally {
        checking = false;
        if (!disposed) {
          schedule();
          if (pendingActivity) {
            pendingActivity = false;
            void check(true);
          }
        }
      }
    }
    function interact(e: Event) {
      if (e.isTrusted && Date.now() - lastSent >= 60000) void check(true);
    }
    function visible() {
      if (!document.hidden) void check(false);
    }
    const actions = ["pointerdown", "keydown", "input", "wheel", "touchmove"];
    for (const event of actions)
      window.addEventListener(event, interact, {
        capture: true,
        passive: true,
      });
    document.addEventListener("visibilitychange", visible);
    schedule();
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timer);
      for (const event of actions)
        window.removeEventListener(event, interact, true);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [session]);
  return { unread, setUnread };
}

export type DeviceEntry = {
  id: string;
  device: string;
  ip: string;
  created_at: string;
  current?: boolean;
  last_active_at?: string;
  expires_at?: string;
  unread?: boolean;
};
export type InboxEntry =
  | (DeviceEntry & { kind: "login" })
  | {
      id: string;
      kind: "request" | "release";
      subject: string;
      created_at: string;
      unread: boolean;
    };
const date = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Irkutsk",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const when = (s: string) => date.format(new Date(s));
export function DeviceList({
  items,
  revoke,
  open,
}: {
  items: (DeviceEntry | InboxEntry)[];
  open?: (item: InboxEntry) => void;
  revoke?: (id: string) => void;
}) {
  return (
    <ul className="device-list">
      {items.map((item) => {
        if ("subject" in item) {
          const request = item.kind === "request";
          const Icon = request ? Package : Tag;
          return (
            <li key={item.id}>
              <Icon aria-hidden="true" size={19} />
              <div>
                <strong>
                  {item.unread && <span className="device-new">Новое · </span>}
                  {request ? "Новая заявка" : `Вышла версия v${item.subject}`}
                </strong>
                <small>{when(item.created_at)}</small>
                <button onClick={() => open?.(item)}>
                  {request ? "Открыть заявку" : "Что нового"}
                </button>
              </div>
            </li>
          );
        }
        const Icon = item.device.startsWith("Телефон")
          ? Smartphone
          : item.device.startsWith("Планшет")
            ? Tablet
            : Monitor;
        return (
          <li key={item.id}>
            <Icon aria-hidden="true" size={19} />
            <div>
              {item.current && (
                <strong className="device-current">Текущий сеанс</strong>
              )}
              {!revoke && (
                <strong>
                  {item.unread && <span className="device-new">Новое · </span>}
                  Вход из нового браузера
                </strong>
              )}
              <div>{item.device}</div>
              <small>Вход · {when(item.created_at)}</small>
              {item.last_active_at && (
                <small>Активность · {when(item.last_active_at)}</small>
              )}
              {item.expires_at && (
                <small>Без действий до {when(item.expires_at)}</small>
              )}
              <small>IP подключения · {item.ip || "не определён"}</small>
              {!item.current && revoke && (
                <button onClick={() => revoke(item.id)}>Завершить сеанс</button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
