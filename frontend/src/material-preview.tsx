import { CompanyPage } from "./company-page";
import { renderToStaticMarkup } from "react-dom/server";
import { BlogArticle } from "./blog-article";
import { MaterialHTML } from "./material-html";
import type { PublishedMaterial } from "./page-data";
import base from "./style.css?inline";
import site from "./site.css?inline";
import theme from "./theme.css?inline";
import materialStyle from "./material.css?inline";

export function MaterialPreview({
  value,
  article,
  page,
  title,
}: {
  value: string;
  article?: PublishedMaterial;
  page?: PublishedMaterial;
  title?: string;
}) {
  const content = page ? (
    <CompanyPage material={{ ...page, body: value }} />
  ) : article ? (
    <BlogArticle material={{ ...article, body: value }} draft />
  ) : (
    <>
      {title && <h1>{title}</h1>}
      <MaterialHTML value={value} />
    </>
  );
  const markup = renderToStaticMarkup(
    <main
      className={
        title || article || page
          ? "wrap information"
          : "wrap product-description"
      }
    >
      {content}
    </main>,
  );
  const dark = document.documentElement.dataset.theme === "dark";
  const srcDoc =
    '<!doctype html><html lang="ru" data-theme="' +
    (dark ? "dark" : "light") +
    '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
    base +
    site +
    theme +
    materialStyle +
    "</style></head><body>" +
    markup +
    "</body></html>";
  return (
    <iframe
      title="Предпросмотр на витрине"
      className="material-preview"
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
    />
  );
}
