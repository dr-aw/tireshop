import { useState, type FormEvent } from "react";
import { api, APIError } from "./admin-api";
import { Modal } from "./admin-modal";
import {
  businessMessage,
  saveEntry,
  type Debt,
  type Task,
} from "./business-data";
import { rub, today, dateLabel } from "./finance-data";

function TaskFields({ task }: { task: Task }) {
  return (
    <>
      <label>
        Что сделать
        <input
          autoFocus
          required
          name="title"
          maxLength={300}
          defaultValue={task.title}
          placeholder="Например, уточнить срок поставки"
        />
      </label>
      <div className="business-pair">
        <label>
          Дата дела
          <input type="date" name="day" defaultValue={task.day} />
        </label>
        <label>
          Источник
          <input
            name="source"
            list="business-sources"
            maxLength={100}
            defaultValue={task.source}
            placeholder="Выберите или впишите"
          />
        </label>
        <datalist id="business-sources">
          {["Точка", "Дром", "Авито", "Сайт"].map((source) => (
            <option value={source} key={source} />
          ))}
        </datalist>
      </div>
      <label>
        Имя или компания
        <input name="person" maxLength={200} defaultValue={task.person} />
      </label>
    </>
  );
}

function DebtFields({ debt }: { debt: Debt }) {
  const [opened, setOpened] = useState(debt.opened_on);
  return (
    <>
      {debt.request_id && (
        <p>
          Продажа № {debt.request_id.slice(0, 8)} · {rub(debt.sale_total_rub)}
        </p>
      )}
      {debt.sale_cancelled && (
        <p role="alert">Продажа отменена. Проверьте остаток долга.</p>
      )}
      <label>
        Кто должен
        <input
          autoFocus={!debt.version}
          name="debtor"
          required
          maxLength={200}
          defaultValue={debt.debtor}
        />
      </label>
      <label>
        Сколько осталось вернуть, ₽
        <input
          type="number"
          inputMode="numeric"
          name="balance"
          autoFocus={!!debt.version}
          required
          min={debt.version ? 0 : 1}
          max={debt.sale_total_rub || Number.MAX_SAFE_INTEGER}
          defaultValue={debt.version ? debt.balance_rub : undefined}
          placeholder="Остаток в рублях"
        />
      </label>
      {debt.version > 0 && (
        <small>Введите новый остаток. Если долг погашен, укажите 0.</small>
      )}
      <div className="business-pair">
        <label>
          Возник
          <input
            type="date"
            name="opened"
            value={opened}
            onChange={(e) => setOpened(e.target.value)}
            readOnly={!!debt.request_id}
            required
            max={today()}
          />
        </label>
        <label>
          Обещали вернуть
          <input
            type="date"
            name="due"
            defaultValue={debt.due_on}
            min={opened}
          />
        </label>
      </div>
    </>
  );
}

type Props = {
  entry: Task | Debt;
  close: () => void;
  saved: (next: Task | Debt) => void;
  expired: () => void;
};

export function BusinessEditor({ entry, close, saved, expired }: Props) {
  const [item, setItem] = useState(entry);
  const [latest, setLatest] = useState<Task | Debt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const task = "title" in item;
  const title = task
    ? item.version
      ? "Изменить дело"
      : "Новое дело"
    : item.version
      ? "Изменить долг"
      : "Новый долг";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || latest) return;
    const fields = new FormData(event.currentTarget);
    const field = (key: string) => String(fields.get(key) ?? "").trim();
    const shared = { contact: field("contact"), note: field("note") };
    const next: Task | Debt =
      "title" in item
        ? {
            ...item,
            ...shared,
            title: field("title"),
            person: field("person"),
            source: field("source"),
            day: field("day"),
          }
        : {
            ...item,
            ...shared,
            debtor: field("debtor"),
            opened_on: field("opened"),
            due_on: field("due"),
            balance_rub: Number(field("balance")),
          };
    setBusy(true);
    setError("");
    try {
      saved(await saveEntry(next));
    } catch (err) {
      setError(businessMessage(err, expired));
      if (
        err instanceof APIError &&
        err.code === "version_conflict" &&
        item.version
      ) {
        try {
          setLatest(
            await api<Task | Debt>((task ? "tasks/" : "debts/") + item.id),
          );
        } catch (loadError) {
          setError(businessMessage(loadError, expired));
        }
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={title} close={close} busy={busy}>
      <form
        onSubmit={submit}
        autoComplete="off"
        className="business-form"
        key={item.version}
      >
        <fieldset disabled={busy}>
          {"title" in item ? (
            <TaskFields task={item} />
          ) : (
            <DebtFields debt={item} />
          )}
          <label>
            Телефон или мессенджер
            <input name="contact" defaultValue={item.contact} maxLength={200} />
          </label>
          <label>
            {task ? "Заметка" : "За что должны"}
            <textarea name="note" maxLength={2000} defaultValue={item.note} />
          </label>
          {error && <p role="alert">{error}</p>}
          {latest && (
            <div className="business-conflict">
              <strong>Сейчас на сервере</strong>
              <p>
                {("title" in latest
                  ? [
                      latest.title,
                      latest.person,
                      latest.source,
                      latest.day && dateLabel(latest.day),
                      latest.done ? "Выполнено" : "Открыто",
                    ]
                  : [
                      latest.debtor,
                      rub(latest.balance_rub),
                      dateLabel(latest.opened_on),
                      latest.due_on && dateLabel(latest.due_on),
                    ]
                )
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p>{[latest.contact, latest.note].filter(Boolean).join(" · ")}</p>
              <button
                type="button"
                onClick={() => {
                  setItem(latest);
                  setLatest(undefined);
                  setError("");
                }}
              >
                Заменить ввод данными с сервера
              </button>
            </div>
          )}
          <div className="business-actions">
            <button type="button" onClick={close}>
              Отмена
            </button>
            <button type="submit" disabled={!!latest} className="admin-primary">
              {busy ? "Сохраняем…" : "Сохранить"}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
