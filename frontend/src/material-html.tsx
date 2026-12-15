import "./material.css";
import { createElement, type ReactNode } from "react";
import { DomUtils, parseDocument } from "htmlparser2";
import { materialImageURL } from "./media-url";

export function cellSpan(value: string | null) {
  return value && /^(?:[1-9]\d?|100)$/.test(value) ? Number(value) : 1;
}

const tags = new Set(
  "p div br h2 h3 strong b em i u ul ol li blockquote center a img table thead tbody tfoot tr th td".split(
    " ",
  ),
);
export function materialText(value: string) {
  if (!/<[a-z]/i.test(value)) return value;
  return DomUtils.innerText(parseDocument(value)).trim();
}
export function MaterialHTML({ value }: { value: string }) {
  if (!/<[a-z]/i.test(value))
    return (
      <div className="material-prose" style={{ whiteSpace: "pre-line" }}>
        {value}
      </div>
    );
  function render(
    node: ReturnType<typeof parseDocument>["children"][number],
    key: number,
    depth: number,
  ): ReactNode {
    if (node.type === "text") return node.data;
    if (node.type !== "tag" || !tags.has(node.name) || depth > 80) return null;
    const { name, attribs } = node;
    if (name === "br") return <br key={key} />;
    if (name === "img") {
      const src = materialImageURL(attribs.src);
      return src ? (
        <img
          key={key}
          src={src}
          referrerPolicy="no-referrer"
          alt={attribs.alt || ""}
          style={{ maxWidth: "100%" }}
        />
      ) : null;
    }
    const children = node.children.map((child, i) =>
      render(child, i, depth + 1),
    );
    if (name === "table") {
      // Browsers insert tbody around bare rows before React hydrates static HTML.
      const section = (tag: string) =>
        children.filter((_, i) => {
          const child = node.children[i];
          return child.type === "tag" && child.name === tag;
        });
      const rows = section("tr");
      return (
        <div className="material-table-scroll" key={key}>
          <table>
            {section("thead")}
            {rows.length > 0 && <tbody>{rows}</tbody>}
            {section("tbody")}
            {section("tfoot")}
          </table>
        </div>
      );
    }
    if (name === "th" || name === "td")
      return createElement(
        name,
        {
          key,
          colSpan: cellSpan(attribs.colspan),
          rowSpan: cellSpan(attribs.rowspan),
        },
        children,
      );
    const href = attribs.href || "";
    const props =
      name === "a" &&
      /^(https?:\/\/|mailto:|tel:|\/(?!\/))/i.test(href) &&
      !/[\\\s]/.test(href)
        ? { href, key }
        : { key };
    return createElement(name, props, children);
  }
  return (
    <div className="material-prose">
      {parseDocument(value).children.map((node, i) => render(node, i, 0))}
    </div>
  );
}
