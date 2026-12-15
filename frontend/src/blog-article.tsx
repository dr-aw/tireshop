import { MaterialHTML, materialText } from "./material-html";
import type { PublishedMaterial } from "./page-data";

export const suggestedTags = ["Блог", "Новость"];
export function articleTags(m: PublishedMaterial) {
  return m.settings?.tags ?? [suggestedTags[0]];
}

export function ArticleTags({ material }: { material: PublishedMaterial }) {
  const tags = [
    ...new Set(
      articleTags(material)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
  if (!tags.length) return null;
  return (
    <span className="blog-tags">
      {tags.map((tag) => (
        <span key={tag} className={tag === "Новость" ? "blog-news" : undefined}>
          {tag}
        </span>
      ))}
    </span>
  );
}

export function articleSummary(m: PublishedMaterial) {
  if (m.summary?.trim()) return m.summary.trim();
  const text = materialText(m.body).replace(/\s+/g, " ").trim();
  return text.length > 170 ? text.slice(0, 167).trimEnd() + "…" : text;
}
export const publicationDate = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Asia/Irkutsk",
});
export function BlogArticle({
  material: m,
  compact = false,
  draft = false,
}: {
  material: PublishedMaterial;
  compact?: boolean;
  draft?: boolean;
}) {
  const summary = articleSummary(m);
  return (
    <article className={"blog-article" + (compact ? " blog-card" : "")}>
      <header>
        <div className="blog-meta">
          <ArticleTags material={m} />
          {m.published_at ? (
            <time dateTime={m.published_at}>
              {publicationDate.format(new Date(m.published_at))}
            </time>
          ) : draft ? (
            <small>Черновик · дата появится при публикации</small>
          ) : null}
        </div>
        {compact ? (
          <h2>
            <a href={"/blog/" + m.slug + "/"}>{m.title}</a>
          </h2>
        ) : (
          <h1>{m.title}</h1>
        )}
        {summary && <p className="blog-summary">{summary}</p>}
      </header>
      {!compact && <MaterialHTML value={m.body} />}
    </article>
  );
}
