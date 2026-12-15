import type { Session } from "./admin-settings";
import { MaterialHTML } from "./material-html";
import { useEffect, useState } from "react";
import { ArrowLeft, Plus, ChevronRight } from "lucide-react";
import { api, APIError } from "./admin-api";
import {
  ArticleTags,
  articleTags,
  suggestedTags,
  articleSummary,
  publicationDate,
} from "./blog-article";
import { MaterialEditor } from "./material-editor";
import {
  contactPhones,
  resolvePageSettings,
  type PageSettings,
} from "./page-settings";

const contactFields = {
  address: "Адрес",
  phone: "Телефон",
  hours: "Режим работы",
  max_url: "Ссылка MAX",
  telegram_url: "Ссылка Telegram",
  whatsapp_url: "Ссылка WhatsApp",
} as const;
type ContactField = keyof typeof contactFields;
const contactKeys = Object.keys(contactFields) as ContactField[];
type Material = {
  slug: string;
  title: string;
  summary: string;
  body: string;
  version: number;
  published: boolean;
  pending?: boolean;
  published_at?: string;
  settings?: PageSettings;
};
const blank: Material = {
  slug: "",
  title: "",
  summary: "",
  body: "",
  version: 0,
  published: false,
};
const sections = { blog: "Блог", about: "О нас", contacts: "Контакты" };
type Section = keyof typeof sections;

function pageForEditing(
  material: Material,
  section: Exclude<Section, "blog">,
): Material {
  const { body_html, tags, ...contacts } = resolvePageSettings(material);
  return {
    ...material,
    body: body_html,
    settings: section === "about" ? { tags } : contacts,
  };
}

type Revision = Pick<Material, "version" | "title" | "body" | "settings"> & {
  summary?: string;
  action: string;
  actor: string | null;
  created_at: string | null;
};
const actions: Record<string, string> = {
  baseline: "Исходная версия",
  draft: "Сохранён черновик",
  publish: "Страница опубликована",
  withdraw: "Возвращена исходная страница",
};
const historyDate = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "medium",
  timeStyle: "short",
});

function changedFields(slug: string, revision: Revision, previous?: Revision) {
  if (!previous) return [];
  const before = resolvePageSettings({ ...previous, slug });
  const after = resolvePageSettings({ ...revision, slug });
  const fields = [];
  if (revision.title !== previous.title) fields.push("Заголовок");
  if (revision.summary !== previous.summary) fields.push("Анонс");
  if (after.body_html !== before.body_html) fields.push("Содержание");
  if (JSON.stringify(after.tags) !== JSON.stringify(before.tags)) {
    fields.push("Теги");
  }
  for (const key of contactKeys) {
    if (slug === "contacts" && after[key] !== before[key]) {
      if (key === "phone") {
        const oldNumbers = contactPhones(before.phone);
        const newNumbers = contactPhones(after.phone);
        for (
          let i = 0;
          i < Math.max(oldNumbers.length, newNumbers.length);
          i++
        ) {
          if ((oldNumbers[i] ?? "") !== (newNumbers[i] ?? ""))
            fields.push("Телефон " + (i + 1));
        }
      } else fields.push(contactFields[key]);
    }
  }
  return fields;
}

function PageHistory({ slug, version }: { slug: string; version: number }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<Revision[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setHistory(null);
    setError("");
    void api<Revision[]>(`materials/${encodeURIComponent(slug)}/history`).then(
      (rows) => {
        if (active) setHistory(rows);
      },
      (error: unknown) => {
        if (active) setError(errorText(error));
      },
    );
    return () => {
      active = false;
    };
  }, [open, slug, version, attempt]);

  return (
    <details
      className="material-history"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>История изменений</summary>
      {open &&
        (error ? (
          <p role="alert">
            {error}{" "}
            <button type="button" onClick={() => setAttempt(attempt + 1)}>
              Повторить
            </button>
          </p>
        ) : !history ? (
          <p role="status">Загрузка истории…</p>
        ) : history.length ? (
          <ol>
            {history.map((revision, index) => {
              const fields = changedFields(slug, revision, history[index + 1]);
              return (
                <li key={revision.version}>
                  <strong>{actions[revision.action] ?? revision.action}</strong>
                  <span>
                    Версия {revision.version}
                    {revision.actor && ` · ${revision.actor}`}
                    {revision.created_at && (
                      <>
                        {" "}
                        ·{" "}
                        <time dateTime={revision.created_at}>
                          {historyDate.format(new Date(revision.created_at))}
                        </time>
                      </>
                    )}
                  </span>
                  {fields.length > 0 && (
                    <span>Изменения в полях «{fields.join("», «")}»</span>
                  )}
                </li>
              );
            })}
          </ol>
        ) : (
          <p>История изменений пуста.</p>
        ))}
    </details>
  );
}

function ContactPhoneFields({
  value,
  readOnly,
  onChange,
}: {
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  const phones = contactPhones(value);
  if (phones.length < 2) phones.push("");
  return (
    <div className="material-phones">
      {phones.map((phone, index) => (
        <div key={index}>
          <label htmlFor={"contact-phone-" + index}>Телефон {index + 1}</label>
          <div className="material-phone-input">
            <input
              id={"contact-phone-" + index}
              type="tel"
              autoComplete="off"
              value={phone}
              aria-describedby={index === 0 ? "header-phone-hint" : undefined}
              onChange={(event) =>
                onChange(
                  phones
                    .map((line, i) => (i === index ? event.target.value : line))
                    .join("\n"),
                )
              }
            />
            {index >= 2 && !readOnly && (
              <button
                type="button"
                aria-label={"Удалить телефон " + (index + 1)}
                onClick={() =>
                  onChange(phones.filter((_, i) => i !== index).join("\n"))
                }
              >
                Удалить
              </button>
            )}
          </div>
          {index === 0 && (
            <small id="header-phone-hint">Отображается в шапке сайта</small>
          )}
        </div>
      ))}
      {phones.length < 3 && !readOnly && (
        <button
          type="button"
          onClick={() => onChange([...phones, ""].join("\n"))}
        >
          <Plus size={16} aria-hidden="true" /> Добавить телефон 3
        </button>
      )}
    </div>
  );
}

function errorText(error: unknown) {
  if (error instanceof APIError && error.status === 404)
    return "API материалов вернул HTTP 404. В локальном dev-контейнере перезапустите mise run dev. На сервере проверьте версию catalog API и маршрут /api/admin/materials.";
  return error instanceof Error ? error.message : "Ошибка запроса материалов";
}
export function AdminMaterials({ role }: { role: Session["role"] }) {
  const [items, setItems] = useState<Material[]>([]),
    [section, setSection] = useState<Section>("blog"),
    [post, setPost] = useState<Material | null>(null);
  const [edits, setEdits] = useState<Material | null>(null),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  async function load() {
    setError("");
    try {
      setItems(await api<Material[]>("materials"));
      setLoaded(true);
    } catch (e) {
      setError(errorText(e));
    }
  }
  useEffect(() => {
    void load();
  }, []);
  const page =
    section === "blog" ? undefined : items.find((m) => m.slug === section);
  const item =
    edits ??
    (section === "blog"
      ? post?.version
        ? (items.find((m) => m.slug === post.slug) ?? post)
        : post
      : page && pageForEditing(page, section));
  const readOnly =
    role === "viewer" || (role === "operator" && section !== "blog");
  const [editingTag, setEditingTag] = useState<number>();
  const tags =
    section === "blog" && item
      ? articleTags(item)
      : (item?.settings?.tags ?? []);
  function editTags(tags: string[]) {
    if (item) setEdits({ ...item, settings: { tags } });
  }
  function navigate(next: Section, selected: Material | null = null) {
    setEditingTag(undefined);
    setSection(next);
    setPost(selected);
    setEdits(null);
    setNotice("");
    if (loaded) setError("");
  }
  async function save(action: string) {
    if (!item) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { slug, title, summary, body, version } = item;
      const settings =
        section === "contacts"
          ? { ...item.settings, phone: item.settings?.phone?.trimEnd() ?? "" }
          : { tags: tags.map((tag) => tag.trim()).filter(Boolean) };
      if (section === "blog" && settings.tags)
        settings.tags = [...new Set(settings.tags)];
      const result = await api<{ version: number }>("materials", "POST", {
        slug,
        title,
        summary,
        body,
        version,
        action,
        settings,
      });
      const saved = {
        ...item,
        settings,
        version: result.version,
        published:
          action === "publish" || (item.published && action === "draft"),
      };
      setEdits(null);
      setPost(saved);
      setItems((current) => [...current.filter((m) => m.slug !== slug), saved]);
      setNotice(
        action === "draft"
          ? "Черновик сохранён"
          : "Снимок обновлён. Изменения появятся после выкладки витрины.",
      );
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const posts = items.filter(
    (x) => x.slug !== "about" && x.slug !== "contacts",
  );
  return (
    <section className="materials-panel admin-card">
      <nav className="materials-sections" aria-label="Разделы материалов">
        {(Object.keys(sections) as Section[]).map((key) => (
          <button
            key={key}
            disabled={busy}
            aria-pressed={section === key}
            onClick={() => navigate(key)}
          >
            {sections[key]}
          </button>
        ))}
      </nav>
      {error && (
        <div role="alert" className="admin-error">
          {error} {!loaded && <button onClick={load}>Повторить</button>}
        </div>
      )}
      {notice && (
        <p role="status" className="admin-notice">
          {notice}
        </p>
      )}
      {!loaded && !error && <p role="status">Загрузка материалов…</p>}
      {loaded && !item && section === "blog" && (
        <>
          <header className="materials-head">
            <h2>Статьи блога</h2>
            {!readOnly && (
              <button
                className="admin-primary"
                onClick={() => navigate("blog", blank)}
              >
                <Plus size={16} />
                Новая статья
              </button>
            )}
          </header>
          {posts.length === 0 ? (
            <p>В блоге пока нет статей.</p>
          ) : (
            <ul className="materials-list">
              {posts.map((m) => (
                <li key={m.slug}>
                  <button onClick={() => navigate("blog", m)}>
                    <span>
                      <strong>{m.title}</strong>
                      <ArticleTags material={m} />
                      <small>{articleSummary(m)}</small>
                      {m.published_at && (
                        <time dateTime={m.published_at}>
                          {publicationDate.format(new Date(m.published_at))}
                        </time>
                      )}
                    </span>
                    <span
                      className={
                        "admin-status " +
                        (m.published ? "delivered" : "delivery")
                      }
                    >
                      {m.published
                        ? m.pending
                          ? "Опубликовано · есть правки"
                          : "Опубликовано"
                        : "Черновик"}
                    </span>
                    <ChevronRight size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {loaded && item && (
        <>
          {section === "blog" && (
            <button
              disabled={busy}
              className="material-back"
              onClick={() => navigate("blog")}
            >
              <ArrowLeft size={16} />К статьям
            </button>
          )}
          <fieldset disabled={busy || readOnly} className="materials-form">
            <h2>
              {section === "blog"
                ? item.version
                  ? readOnly
                    ? "Просмотр статьи"
                    : "Редактирование статьи"
                  : "Новая статья"
                : sections[section]}
            </h2>
            <label>
              Заголовок
              <input
                value={item.title}
                onChange={(e) => setEdits({ ...item, title: e.target.value })}
              />
            </label>
            {section === "blog" && (
              <label>
                Адрес материала
                <input
                  value={item.slug}
                  disabled={!!item.version}
                  placeholder="vybor-shin"
                  onChange={(e) => setEdits({ ...item, slug: e.target.value })}
                />
              </label>
            )}
            <label>
              Анонс
              <textarea
                rows={2}
                value={item.summary}
                onChange={(e) => setEdits({ ...item, summary: e.target.value })}
              />
            </label>
            {section !== "contacts" && (
              <fieldset className="material-page-settings">
                <legend>Теги</legend>
                {section === "blog" && (
                  <div className="material-tag-presets">
                    {suggestedTags.map((tag) => (
                      <label key={tag}>
                        <input
                          type="checkbox"
                          checked={tags.includes(tag)}
                          disabled={!tags.includes(tag) && tags.length >= 32}
                          onChange={(e) =>
                            editTags(
                              e.target.checked
                                ? [...tags, tag]
                                : tags.filter((value) => value !== tag),
                            )
                          }
                        />
                        {tag}
                      </label>
                    ))}
                  </div>
                )}
                {tags.map((tag, index) =>
                  section === "blog" &&
                  index !== editingTag &&
                  suggestedTags.includes(tag) ? null : (
                    <div className="material-tag" key={index}>
                      <input
                        aria-label={`Тег ${index + 1}`}
                        value={tag}
                        onFocus={() => setEditingTag(index)}
                        onBlur={() => setEditingTag(undefined)}
                        onChange={(e) =>
                          editTags(
                            tags.map((value, i) =>
                              i === index ? e.target.value : value,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        hidden={readOnly}
                        aria-label={`Удалить тег ${index + 1}`}
                        onClick={() =>
                          editTags(tags.filter((_, i) => i !== index))
                        }
                      >
                        Удалить
                      </button>
                    </div>
                  ),
                )}
                <button
                  hidden={readOnly}
                  type="button"
                  disabled={tags.length >= 32}
                  onClick={() => editTags([...tags, ""])}
                >
                  <Plus size={16} /> Добавить тег
                </button>
              </fieldset>
            )}
            {section === "contacts" && (
              <fieldset className="material-page-settings material-contact-fields">
                <legend>Контактные данные</legend>
                <ContactPhoneFields
                  value={item.settings?.phone ?? ""}
                  readOnly={readOnly}
                  onChange={(phone) =>
                    setEdits({ ...item, settings: { ...item.settings, phone } })
                  }
                />
                {contactKeys.map((key) => {
                  if (key === "phone") return null;
                  const Field = key.endsWith("_url") ? "input" : "textarea";
                  return (
                    <label key={key}>
                      {contactFields[key]}
                      <Field
                        type={Field === "input" ? "url" : undefined}
                        rows={Field === "textarea" ? 2 : undefined}
                        value={item.settings?.[key] ?? ""}
                        onChange={(e) =>
                          setEdits({
                            ...item,
                            settings: {
                              ...item.settings,
                              [key]: e.target.value,
                            },
                          })
                        }
                      />
                    </label>
                  );
                })}
              </fieldset>
            )}
            {readOnly ? (
              <MaterialHTML value={item.body} />
            ) : (
              <MaterialEditor
                canUpload={role === "admin"}
                page={section === "blog" ? undefined : item}
                article={section === "blog" ? item : undefined}
                title={item.title}
                key={section + (item.version ? item.slug : "new")}
                value={item.body}
                onChange={(body) => setEdits({ ...item, body })}
              />
            )}
            {!readOnly && (
              <div className="material-actions">
                <button onClick={() => save("draft")}>
                  Сохранить черновик
                </button>
                {role === "admin" && (
                  <button
                    className="admin-primary"
                    onClick={() => save("publish")}
                  >
                    Опубликовать
                  </button>
                )}
                {role === "admin" && item.published && (
                  <button onClick={() => save("withdraw")}>
                    {section === "blog"
                      ? "Снять с публикации"
                      : "Вернуть исходную страницу"}
                  </button>
                )}
              </div>
            )}
          </fieldset>
        </>
      )}
      {page && (
        <PageHistory key={page.slug} slug={page.slug} version={page.version} />
      )}
    </section>
  );
}
