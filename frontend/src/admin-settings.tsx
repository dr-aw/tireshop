import {
  DeviceList,
  useSessionActivity,
  type DeviceEntry,
  type InboxEntry,
} from "./admin-sessions";
import { ArrowLeft, Bell, Settings, X } from "lucide-react";
import { PasswordField } from "./password-field";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, APIError } from "./admin-api";

export const roleLabels = {
  admin: "Администратор",
  operator: "Оператор",
  viewer: "Наблюдатель",
};
type Identity = { username: string; role: keyof typeof roleLabels };
export type Session = Identity & {
  session_id: string;
  remaining_seconds: number;
  unread: boolean;
};
type Account = Identity & {
  active: boolean;
  version: number;
  disabled_at?: string;
  disabled_by?: string;
};

const titles = {
  menu: "Настройки",
  sessions: "Активные сеансы",
  notifications: "Уведомления",
  password: "Сменить пароль",
  users: "Управление ролями и пользователями",
  roles: "Права доступа",
  create: "Новый пользователь",
  edit: "Изменить пользователя",
  disable: "Отключить пользователя",
};
type Screen = keyof typeof titles;

const roles = ["admin", "operator", "viewer"] as const;
const permissions: [string, readonly Session["role"][]][] = [
  ["Просмотр каталога", roles],
  ["Изменение товаров, фотографий и порядка витрины", ["admin"]],
  ["Просмотр продаж и заявок", roles],
  ["Оформление продаж и обработка заявок", ["admin", "operator"]],
  ["Дела, долги и календарь", ["admin", "operator"]],
  ["Финансы, статистика и графики", ["admin", "operator"]],
  ["Внесение и отмена своих расходов", ["admin", "operator"]],
  ["Отмена чужих расходов", ["admin"]],
  ["Сохранение черновиков блога", ["admin", "operator"]],
  ["Публикация статей", ["admin"]],
  ["Редактирование страниц сайта", ["admin"]],
  ["Экспорт XLSX", ["admin", "operator"]],
  ["Импорт XLSX", ["admin"]],
  ["Смена своего пароля", roles],
  ["Управление сотрудниками", ["admin"]],
];

function RoleTable() {
  return (
    <table className="role-table" aria-labelledby="account-title">
      <thead>
        <tr>
          <th scope="col">Возможность</th>
          {roles.map((role) => (
            <th scope="col" key={role}>
              <span>{roleLabels[role]}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {permissions.map(([action, allowed]) => (
          <tr key={action}>
            <th scope="row">{action}</th>
            {roles.map((role) => {
              const granted = allowed.includes(role);
              return (
                <td key={role} className={granted ? "granted" : "denied"}>
                  {granted ? "Да" : "Нет"}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function generatePassword() {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return Array.from(
    crypto.getRandomValues(new Uint8Array(18)),
    (byte) => alphabet[byte & 63],
  ).join("");
}

function NewPassword() {
  const [value, setValue] = useState("");

  return (
    <>
      <PasswordField
        label="Новый пароль"
        name="password"
        required
        minLength={15}
        autoComplete="new-password"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-describedby="password-rule"
      />
      <small id="password-rule">
        Не менее 15 символов. Генератор подберёт 18.
      </small>
      <button type="button" onClick={() => setValue(generatePassword())}>
        Сгенерировать
      </button>
    </>
  );
}

const services = [
  ["products", "Каталог"],
  ["requests", "Продажи"],
  ["exchange", "Обмен XLSX"],
] as const;

function ServiceCheck({ path, name }: { path: string; name: string }) {
  const [result, setResult] = useState<{ error: string; ms: number }>();
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function check() {
      if (pending) return;
      pending = true;
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(10000),
      ]);
      const start = performance.now();
      let error = "";
      try {
        const response = await fetch(`/api/admin/${path}/ready`, {
          signal,
          cache: "no-store",
          redirect: "error",
        });
        if (response.status !== 200) error = `HTTP ${response.status}`;
        else if ((await response.json().catch(() => null))?.status !== "ready")
          error = "Неверный ответ";
      } catch {
        error = signal.aborted ? "Таймаут" : "Нет связи";
      }
      pending = false;
      if (!controller.signal.aborted)
        setResult({ error, ms: Math.round(performance.now() - start) });
    }
    void check();
    const timer = window.setInterval(check, 6000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [path]);

  const status = !result ? "Проверка" : result.error || "Доступен";
  return (
    <li>
      <span
        role="img"
        aria-label={status}
        title={status}
        className={!result ? "pending" : result.error ? "failed" : "ready"}
      />
      {name}
      <span>
        {result
          ? `${result.error && result.error + " · "}${result.ms} мс`
          : "…"}
      </span>
    </li>
  );
}

export function AdminSettings({
  session,
  disabled,
  signOut,
  openRequest,
  openRelease,
}: {
  session: Session;
  openRequest: (id: string) => void;
  openRelease: (version: string) => void;
  disabled: boolean;
  signOut: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<Screen>("menu");
  const { unread, setUnread } = useSessionActivity(session, signOut);
  const [devices, setDevices] = useState<DeviceEntry[]>([]);
  const [inbox, setInbox] = useState<InboxEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [users, setUsers] = useState<Account[]>([]);
  const [target, setTarget] = useState<Account>();
  const [login, setLogin] = useState("");
  const [reset, setReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  function navigate(to: Screen, user?: Account) {
    setError("");
    setNotice("");
    setScreen(to);
    setTarget(user);
    setLogin(user?.username ?? "");
    setReset(false);
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof APIError && e.status === 401)
        signOut("Сессия завершена. Войдите заново.");
      else setError(e instanceof Error ? e.message : "Нет связи с сервером");
    } finally {
      setBusy(false);
    }
  }
  async function list(message = "") {
    navigate("users");
    setUsers([]);
    setNotice(message);
    setUsers(await api<Account[]>("users"));
  }
  async function devicesPage() {
    navigate("sessions");
    setDevices([]);
    setDevices(await api<DeviceEntry[]>("sessions"));
  }
  async function notifications(before?: string) {
    navigate("notifications");
    const page = await api<{
      items: InboxEntry[];
      has_more: boolean;
      unread: boolean;
    }>("notifications/inbox" + (before ? "?before=" + before : ""));
    setInbox((old) => (before ? [...old, ...page.items] : page.items));
    setHasMore(page.has_more);
    setUnread(page.unread);
  }
  function openNotice(item: InboxEntry) {
    if (item.kind === "login") return;
    void run(async () => {
      if (item.unread) {
        await api("notifications/inbox/read", "POST", { id: item.id });
        setUnread((await api<Session>("session")).unread);
      }
      dialog.current?.close();
      if (item.kind === "release") openRelease(item.subject);
      else openRequest(item.subject);
    });
  }
  function revoke(id: string) {
    void run(async () => {
      await api("sessions/" + id + "/revoke", "POST", {});
      await devicesPage();
      setNotice(
        id === "others" ? "Другие сеансы завершены." : "Сеанс завершён.",
      );
    });
  }
  const self = screen === "password";
  const creating = screen === "create";
  const restoring =
    creating &&
    users.some((u) => !u.active && u.username === login.trim().toLowerCase());
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const password = data.get("password")?.toString();
    if (
      password !== undefined &&
      (Array.from(password).length < 15 ||
        new TextEncoder().encode(password).length > 1024)
    ) {
      setError("Используйте не менее 15 символов, максимум 1024 байта.");
      return;
    }
    void run(async () => {
      if (self) {
        await api("password", "POST", {
          current_password: data.get("current_password"),
          password,
        });
        signOut("Пароль изменён. Войдите с новым паролем.");
        return;
      }
      const { restored } = await api<{ restored: boolean }>(
        "users",
        creating ? "POST" : "PUT",
        {
          username: login,
          role: data.get("role"),
          version: target?.version,
          password,
        },
      );
      await list(
        restored
          ? "Такая учётная запись уже была. Она снова активна."
          : creating
            ? "Пользователь создан."
            : "Изменения сохранены. Предыдущие сеансы завершены.",
      );
    });
  }
  return (
    <>
      <button
        className="admin-settings admin-bell"
        aria-label={unread ? "Уведомления, есть непрочитанные" : "Уведомления"}
        title="Уведомления"
        disabled={disabled}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
          void run(() => notifications());
        }}
      >
        <Bell size={19} aria-hidden="true" />
        {unread && <span />}
      </button>
      <button
        className="admin-settings"
        aria-label="Настройки"
        title="Настройки"
        disabled={disabled}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <Settings size={20} aria-hidden="true" />
      </button>
      <dialog
        className="account-dialog"
        data-screen={screen}
        ref={dialog}
        aria-labelledby="account-title"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => {
          setOpen(false);
          navigate("menu");
          setUsers([]);
          setDevices([]);
          setInbox([]);
          setHasMore(false);
        }}
      >
        <div className="account-row">
          <h2 id="account-title">{titles[screen]}</h2>
          <button
            disabled={busy}
            aria-label="Закрыть настройки"
            onClick={() => dialog.current?.close()}
          >
            <X size={18} />
          </button>
        </div>
        <fieldset disabled={busy} key={screen}>
          {screen === "menu" && (
            <>
              <button onClick={() => void run(() => devicesPage())}>
                {titles.sessions}
              </button>
              <button onClick={() => navigate("password")}>
                {titles.password}
              </button>
              {session.role === "admin" && (
                <button onClick={() => void run(() => list())}>
                  {titles.users}
                </button>
              )}
              {open && (
                <ul
                  className="service-checks"
                  aria-label="Доступность сервисов"
                  aria-live="polite"
                >
                  {services.map(([path, name]) => (
                    <ServiceCheck key={path} path={path} name={name} />
                  ))}
                </ul>
              )}
            </>
          )}
          {screen === "sessions" && (
            <>
              <small>
                Время указано по Иркутску. Сеанс длится до 32 часов и
                завершается через 4 часа без действий. IP может принадлежать
                шлюзу.
              </small>
              <DeviceList items={devices} revoke={revoke} />
              {devices.some((d) => !d.current) && (
                <button onClick={() => revoke("others")}>
                  Завершить все остальные
                </button>
              )}
              <button onClick={() => void run(() => devicesPage())}>
                Обновить список
              </button>
            </>
          )}
          {screen === "notifications" && (
            <>
              <small>
                За 90 дней · Время по Иркутску. Первый вход, приватное окно или
                очистка cookie тоже считаются новым браузером.
              </small>
              {!busy && !error && inbox.length === 0 && (
                <p>Уведомлений пока нет.</p>
              )}
              <DeviceList items={inbox} open={openNotice} />
              {hasMore && (
                <button
                  onClick={() =>
                    void run(() => notifications(inbox.at(-1)?.id))
                  }
                >
                  Показать ещё
                </button>
              )}
              {unread && (
                <button
                  onClick={() =>
                    void run(async () => {
                      await api("notifications/inbox/read", "POST", {
                        all: true,
                      });
                      setUnread(false);
                      setInbox(inbox.map((d) => ({ ...d, unread: false })));
                    })
                  }
                >
                  Отметить все прочитанными
                </button>
              )}
              <button onClick={() => void run(() => devicesPage())}>
                Активные сеансы
              </button>
            </>
          )}
          {notice && (
            <p role="status" className="admin-notice">
              {notice}
            </p>
          )}
          {session.role === "admin" && screen === "roles" && <RoleTable />}
          {session.role === "admin" && screen === "users" && (
            <>
              <button
                className="admin-primary"
                onClick={() => navigate("create")}
              >
                Добавить пользователя
              </button>
              <button
                className="account-roles"
                onClick={() => navigate("roles")}
              >
                Просмотреть роли
              </button>
              <small>
                Администраторы защищены. Менять их права, пароли и отключать их
                здесь нельзя.
              </small>
              <button onClick={() => void run(() => list())}>
                Обновить список
              </button>
              <table className="account-table" aria-label="Пользователи и роли">
                <thead>
                  <tr>
                    <th scope="col">Логин</th>
                    <th scope="col">Роль</th>
                    <th scope="col">Статус</th>
                    <th scope="col">Действия</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.username}>
                      <td>
                        <strong>{u.username}</strong>
                      </td>
                      <td>{roleLabels[u.role]}</td>
                      <td>
                        <strong
                          className={
                            u.active ? "account-active" : "account-disabled"
                          }
                        >
                          {u.active ? "Активен" : "Отключён"}
                        </strong>
                        {!u.active && (
                          <small>
                            {u.disabled_at &&
                              new Date(u.disabled_at).toLocaleString("ru-RU")}
                            {u.disabled_by && " · " + u.disabled_by}
                          </small>
                        )}
                      </td>
                      <td>
                        {u.role === "admin" ? (
                          "—"
                        ) : u.active ? (
                          <button onClick={() => navigate("edit", u)}>
                            Изменить
                          </button>
                        ) : (
                          <button onClick={() => navigate("create", u)}>
                            Восстановить
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {screen === "disable" && target && (
            <>
              <p>
                Отключить доступ для <strong>{target.username}</strong>? Все
                сеансы завершатся. Запись останется в базе.
              </p>
              <button
                className="admin-primary"
                onClick={() =>
                  void run(async () => {
                    await api("users/disable", "POST", {
                      username: target.username,
                      version: target.version,
                    });
                    await list("Пользователь отключён.");
                  })
                }
              >
                Подтвердить отключение
              </button>
            </>
          )}
          {(self || creating || screen === "edit") && (
            <form onSubmit={submit}>
              <label>
                Логин
                <input
                  name="username"
                  autoComplete="username"
                  required
                  maxLength={80}
                  readOnly={!creating || !!target}
                  value={self ? session.username : login}
                  onChange={(e) => setLogin(e.target.value)}
                />
              </label>
              {restoring && (
                <p role="status" className="admin-notice">
                  Этот логин уже использовался. Учётная запись снова станет
                  активной с указанными ролью и паролем.
                </p>
              )}
              {self ? (
                <PasswordField
                  label="Текущий пароль"
                  name="current_password"
                  required
                  autoComplete="current-password"
                />
              ) : (
                <>
                  <label>
                    Роль
                    <select name="role" defaultValue={target?.role ?? "viewer"}>
                      <option value="viewer">Наблюдатель</option>
                      <option value="operator">Оператор</option>
                    </select>
                  </label>
                  <small>
                    Наблюдателю недоступны финансы и обмен XLSX. Оператор видит
                    финансы, вносит расходы и отменяет только свои. Также он
                    оформляет продажи, обрабатывает заявки, сохраняет черновики
                    блога и выгружает XLSX.
                  </small>
                </>
              )}
              {screen === "edit" && (
                <label className="admin-check">
                  <input
                    type="checkbox"
                    checked={reset}
                    onChange={(e) => setReset(e.target.checked)}
                  />
                  Задать новый пароль
                </label>
              )}
              {(self || creating || reset) && <NewPassword />}
              {!creating && (
                <small>
                  После сохранения все сеансы этой учётной записи завершатся.
                </small>
              )}
              <button className="admin-primary">
                {self
                  ? "Сменить пароль"
                  : restoring
                    ? "Восстановить"
                    : creating
                      ? "Создать"
                      : "Сохранить"}
              </button>
              {screen === "edit" && (
                <button
                  type="button"
                  onClick={() => navigate("disable", target)}
                >
                  Отключить пользователя
                </button>
              )}
            </form>
          )}
          {busy && !restoring && !notice && (
            <span role="status">Подождите…</span>
          )}
          {error && <p role="alert">{error}</p>}
          {screen !== "menu" && (
            <button
              className="account-back"
              onClick={() =>
                screen === "disable"
                  ? navigate("edit", target)
                  : navigate(
                      screen === "create" ||
                        screen === "edit" ||
                        screen === "roles"
                        ? "users"
                        : "menu",
                    )
              }
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Назад
            </button>
          )}
        </fieldset>
      </dialog>
    </>
  );
}

// User by Dazzle UI, CC Attribution. Recolored and resized from SVG Repo.
export function UserIcon() {
  return (
    <svg
      width="20"
      height="20"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <desc>
        User by Dazzle UI · https://www.svgrepo.com/svg/532362/user · CC
        Attribution https://www.svgrepo.com/page/licensing/#CC%20Attribution ·
        размер и цвет изменены
      </desc>
      <path d="M16 7C16 9.20914 14.2091 11 12 11C9.79086 11 8 9.20914 8 7C8 4.79086 9.79086 3 12 3C14.2091 3 16 4.79086 16 7Z" />
      <path d="M12 14C8.13401 14 5 17.134 5 21H19C19 17.134 15.866 14 12 14Z" />
    </svg>
  );
}
