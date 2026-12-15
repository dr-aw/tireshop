import { useEffect, useState } from "react";
import { ViewMode } from "./view-mode";
import { BlogArticle } from "./blog-article";
import { CompanyPage, defaultPages } from "./company-page";
import { SiteHeader, SiteFooter, useCartCount } from "./site-shell";
import type { PublishedMaterial } from "./page-data";

const blogViewKey = "tireshop.blog.view";

function BlogFeed({ posts }: { posts: PublishedMaterial[] }) {
  const [list, setList] = useState<boolean | null>(null);
  useEffect(() => {
    try {
      setList(localStorage.getItem(blogViewKey) === "list");
    } catch {
      setList(false);
    }
  }, []);
  function changeView(next: boolean) {
    setList(next);
    try {
      localStorage.setItem(blogViewKey, next ? "list" : "grid");
    } catch {
      /* The switch also works when storage is blocked. */
    }
  }
  return (
    <>
      <div className="blog-heading">
        <h1>Блог</h1>
        {list !== null && (
          <ViewMode label="Вид блога" list={list} onChange={changeView} />
        )}
      </div>
      <div className={list ? "blog-feed blog-list" : "blog-feed"}>
        {posts.map((post) => (
          <BlogArticle key={post.slug} material={post} compact />
        ))}
      </div>
    </>
  );
}

export function Information({
  path,
  headerPhone,
  materials = [],
}: {
  path: string;
  headerPhone?: string;
  materials?: PublishedMaterial[];
}) {
  const article = materials.find(
    (m) =>
      (!["about", "contacts"].includes(m.slug) &&
        path === "/blog/" + m.slug + "/") ||
      (["about", "contacts"].includes(m.slug) && path === "/" + m.slug + "/"),
  );
  const count = useCartCount();
  return (
    <>
      <SiteHeader path={path} headerPhone={headerPhone} count={count} />
      <main className="wrap information">
        <a
          className="back-link"
          href={path.startsWith("/blog/") && article ? "/blog/" : "/"}
        >
          {path.startsWith("/blog/") && article ? "← Все статьи" : "← Каталог"}
        </a>
        {article && path.startsWith("/blog/") ? (
          <BlogArticle material={article} />
        ) : path === "/about/" || path === "/contacts/" ? (
          <CompanyPage
            material={
              article ?? defaultPages[path === "/about/" ? "about" : "contacts"]
            }
          />
        ) : path === "/blog/" ? (
          <>
            <p className="eyebrow">О ШИНАХ И ДИСКАХ</p>
            {materials.length > 0 ? (
              <BlogFeed posts={materials} />
            ) : (
              <>
                <h1>Блог</h1>
                <section className="blog-empty">
                  <span aria-hidden="true">▤</span>
                  <h2>Полезные материалы — скоро</h2>
                  <p>
                    Готовим статьи о выборе шин и дисков для грузового
                    транспорта.
                  </p>
                  <a href="/">Перейти в каталог →</a>
                </section>
              </>
            )}
          </>
        ) : (
          <>
            <p className="eyebrow">404</p>
            <h1>Страница не найдена</h1>
            <p>Возможно, адрес изменился или страница больше недоступна.</p>
            <a className="info-action" href="/">
              Перейти в каталог →
            </a>
          </>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
