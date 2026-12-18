import { useEffect, useEffectEvent, useState } from "react";
import { api, APIError } from "./admin-api";

type Entry = {
  id: string;
  version: number;
  contact: string;
  note: string;
};
export type Task = Entry & {
  title: string;
  person: string;
  source: string;
  day: string;
  done: boolean;
};
export type Debt = Entry & {
  debtor: string;
  opened_on: string;
  due_on: string;
  request_id: string;
  balance_rub: number;
  sale_total_rub: number;
  sale_cancelled: boolean;
};
export type TaskPage = { items: Task[]; total: number; has_more: boolean };
export type DebtPage = {
  items: Debt[];
  total_rub: string;
  filtered_rub: string;
  has_more: boolean;
};

export function newTask(day = "", debt?: Debt): Task {
  return {
    id: crypto.randomUUID(),
    version: 0,
    day,
    title: debt ? "Связаться по поводу долга" : "",
    person: debt?.debtor ?? "",
    contact: debt?.contact ?? "",
    note: debt?.note ?? "",
    source: "",
    done: false,
  };
}

export function newDebt(day: string): Debt {
  return {
    id: crypto.randomUUID(),
    version: 0,
    opened_on: day,
    due_on: "",
    request_id: "",
    debtor: "",
    contact: "",
    note: "",
    balance_rub: 0,
    sale_total_rub: 0,
    sale_cancelled: false,
  };
}

export function businessMessage(err: unknown, expired: () => void) {
  if (err instanceof APIError) {
    if (err.status === 401) expired();
    return err.message;
  }
  return "Нет ответа от сервера. Проверьте соединение и повторите запрос.";
}

// Send only editable fields. Updated rows also contain server-only metadata.
export function saveEntry(entry: Task | Debt) {
  const { id, version, contact, note } = entry;
  const base = { id, version, contact, note };
  const method = version ? "PUT" : "POST",
    suffix = version ? "/" + id : "";
  if ("title" in entry) {
    const { title, person, source, day, done } = entry;
    return api<Task>("tasks" + suffix, method, {
      ...base,
      title,
      person,
      source,
      day,
      done,
    });
  }
  const { debtor, opened_on, due_on, request_id, balance_rub } = entry;
  return api<Debt>("debts" + suffix, method, {
    ...base,
    debtor,
    opened_on,
    due_on,
    request_id,
    balance_rub,
  });
}

export function useBusinessPage<T>(
  resource: "tasks" | "debts",
  params: Record<string, string>,
  query: string,
  revision: number,
  expired: () => void,
) {
  const path =
    resource + (query ? "/search" : "") + "?" + new URLSearchParams(params);
  const key = JSON.stringify([path, query, revision]);
  const [response, setResponse] = useState<{
    key: string;
    data?: T;
    error?: string;
  }>();
  const onExpire = useEffectEvent(expired);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const run = () =>
      api<T>(
        path,
        query ? "POST" : "GET",
        query ? { query } : undefined,
        undefined,
        signal,
      )
        .then((data) => {
          if (!signal.aborted) setResponse({ key, data });
        })
        .catch((err) => {
          if (!signal.aborted)
            setResponse({ key, error: businessMessage(err, onExpire) });
        });
    const timer = setTimeout(run, query ? 220 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, path, query]);
  return response?.key === key ? response : undefined;
}
