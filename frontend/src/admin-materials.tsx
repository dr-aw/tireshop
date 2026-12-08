import { useEffect, useState } from "react";
import { ArrowLeft, Plus, ChevronRight } from "lucide-react";
import { api, APIError } from "./admin-api";
import { articleSummary, publicationDate } from "./blog-article";
import { MaterialEditor } from "./material-editor";

type Material = {
  slug: string;
  title: string;
  summary: string;
  body: string;
  version: number;
  published: boolean;
  pending?: boolean;
  published_at?: string;
};
const blank: Material = {
  slug: "",
  title: "",
  summary: "",
  body: "",
  version: 0,
  published: false,
};
const sections = { about: "О нас", contacts: "Контакты", blog: "Блог" };
type Section = keyof typeof sections;
function errorText(error: unknown) {
  if (error instanceof APIError && error.status === 404)
    return "API материалов вернул HTTP 404. В локальном dev-контейнере перезапустите mise run dev. На сервере проверьте версию catalog API и маршрут /api/admin/materials.";
  return error instanceof Error ? error.message : "Ошибка запроса материалов";
}
export function AdminMaterials() {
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
  const item =
    edits ??
    (section === "blog"
      ? post?.version
        ? (items.find((m) => m.slug === post.slug) ?? post)
        : post
      : items.find((x) => x.slug === section));
  function navigate(next: Section, selected: Material | null = null) {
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
      const result = await api<{ version: number }>("materials", "POST", {
        slug,
        title,
        summary,
        body,
        version,
        action,
      });
      const saved = {
        ...item,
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
      <h1>Материалы</h1>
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
            <button
              className="admin-primary"
              onClick={() => navigate("blog", blank)}
            >
              <Plus size={16} />
              Новая статья
            </button>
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
        <fieldset disabled={busy} className="materials-form">
          {section === "blog" && (
            <button className="material-back" onClick={() => navigate("blog")}>
              <ArrowLeft size={16} />К статьям
            </button>
          )}
          <h2>
            {section === "blog"
              ? item.version
                ? "Редактирование статьи"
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
          <MaterialEditor
            article={section === "blog" ? item : undefined}
            title={item.title}
            key={section + (item.version ? item.slug : "new")}
            value={item.body}
            onChange={(body) => setEdits({ ...item, body })}
          />
          <div className="material-actions">
            <button onClick={() => save("draft")}>Сохранить черновик</button>
            <button className="admin-primary" onClick={() => save("publish")}>
              Опубликовать
            </button>
            {item.published && (
              <button onClick={() => save("withdraw")}>
                {section === "blog"
                  ? "Снять с публикации"
                  : "Вернуть исходную страницу"}
              </button>
            )}
          </div>
        </fieldset>
      )}
    </section>
  );
}
