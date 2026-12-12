import {
  DeviceList,
  useSessionActivity,
  type DeviceEntry,
} from "./admin-sessions";
import { Bell, ArrowLeft, X } from "lucide-react";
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
  ["Изменение товаров и фотографий", ["admin"]],
  ["Просмотр продаж и заявок", roles],
  ["Оформление продаж и обработка заявок", ["admin", "operator"]],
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
}: {
  session: Session;
  disabled: boolean;
  signOut: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<Screen>("menu");
  const { unread, setUnread } = useSessionActivity(session, signOut);
  const [devices, setDevices] = useState<DeviceEntry[]>([]);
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
  async function devicesPage(page: "sessions" | "notifications") {
    navigate(page);
    setDevices([]);
    const items = await api<DeviceEntry[]>(page);
    setDevices(items);
    if (page === "notifications") setUnread(items.some((i) => i.unread));
  }
  function revoke(id: string) {
    void run(async () => {
      await api("sessions/" + id + "/revoke", "POST", {});
      await devicesPage("sessions");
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
          void run(() => devicesPage("notifications"));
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
        <GearIcon />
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
              <button onClick={() => void run(() => devicesPage("sessions"))}>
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
              <button onClick={() => void run(() => devicesPage("sessions"))}>
                Обновить список
              </button>
            </>
          )}
          {screen === "notifications" && (
            <>
              <small>
                Входы за 90 дней по Иркутску. Первый вход, приватное окно или
                очистка cookie тоже считаются новым браузером.
              </small>
              {!busy && !error && devices.length === 0 && (
                <p>Уведомлений пока нет.</p>
              )}
              <DeviceList items={devices} />
              {devices.some((d) => d.unread) && (
                <button
                  onClick={() =>
                    void run(async () => {
                      await api("notifications/read", "POST", {});
                      setUnread(false);
                      setDevices(devices.map((d) => ({ ...d, unread: false })));
                    })
                  }
                >
                  Отметить все прочитанными
                </button>
              )}
              <button onClick={() => void run(() => devicesPage("sessions"))}>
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

// SVG Repo License · https://www.svgrepo.com/svg/202338/settings-gear
function GearIcon() {
  return (
    <svg
      width="20"
      height="20"
      aria-hidden="true"
      viewBox="0 0 512 512"
      fill="currentColor"
    >
      <path d="M512,310.849V201.151h-42.52c-5.156-20.179-13.111-39.377-23.75-57.313l30.072-30.073l-77.568-77.568L368.161,66.27 c-17.936-10.639-37.134-18.594-57.313-23.75V0H201.151v42.519c-20.179,5.156-39.377,13.111-57.313,23.75l-30.072-30.073 l-77.567,77.569l30.073,30.073c-10.639,17.936-18.594,37.134-23.75,57.313H0v109.698H42.52 c5.156,20.179,13.111,39.377,23.75,57.313l-30.073,30.073l77.569,77.568l30.073-30.073c17.936,10.639,37.134,18.594,57.313,23.75 V512h109.698v-42.52c20.179-5.156,39.377-13.111,57.313-23.75l30.073,30.073l77.568-77.568l-30.073-30.073 c10.639-17.936,18.594-37.134,23.75-57.313H512z M444.803,280.433l-2.405,12.287c-4.86,24.827-14.495,48.081-28.638,69.117 l-6.985,10.388l26.012,26.011l-34.552,34.552l-26.011-26.012l-10.388,6.985c-21.037,14.143-44.291,23.778-69.117,28.638 l-12.286,2.405v36.779h-48.863h-0.001v-36.781l-12.286-2.405c-24.827-4.86-48.081-14.495-69.117-28.638l-10.388-6.985 l-26.011,26.012l-34.552-34.552l26.012-26.011l-6.985-10.389c-14.143-21.037-23.778-44.291-28.638-69.117l-2.405-12.286H30.418 v-48.863h36.781l2.405-12.286c4.86-24.827,14.495-48.081,28.638-69.117l6.985-10.388l-26.012-26.011l34.552-34.552l26.011,26.012 l10.388-6.985c21.037-14.143,44.291-23.778,69.117-28.638l12.286-2.405V30.417h48.863v36.781l12.286,2.405 c24.827,4.86,48.081,14.495,69.117,28.638l10.388,6.985l26.011-26.012l34.552,34.552l-26.012,26.011l6.985,10.388 c14.143,21.037,23.778,44.291,28.638,69.117l2.405,12.287h36.779v48.863H444.803z" />
      <path d="M256,96.816c-87.773,0-159.182,71.409-159.182,159.183S168.227,415.183,256,415.183 c87.774,0,159.183-71.409,159.183-159.183S343.773,96.816,256,96.816z M256,384.766c-71.001,0-128.765-57.764-128.765-128.766 S184.999,127.233,256,127.233c71.002,0,128.765,57.764,128.765,128.766S327.001,384.766,256,384.766z" />
      <path d="M256,154.259c-56.099,0-101.74,45.641-101.74,101.741S199.9,357.74,256,357.74s101.74-45.641,101.74-101.741 S312.099,154.259,256,154.259z M256,327.324c-39.327,0-71.322-31.996-71.322-71.323c0-39.327,31.995-71.323,71.322-71.323 s71.322,31.996,71.322,71.323S295.327,327.324,256,327.324z" />
    </svg>
  );
}
