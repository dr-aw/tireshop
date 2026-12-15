import {
  Pilcrow,
  CornerDownLeft,
  Heading2,
  Heading3,
  Bold,
  Italic,
  AlignCenter,
  Quote,
  List,
  ListOrdered,
  Link,
  ImagePlus,
  Table2,
  RemoveFormatting,
  Undo2,
  Redo2,
  Code2,
  Eye,
} from "lucide-react";
import { Suspense, lazy, useState, useEffect } from "react";
import { Node, type Editor } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { materialImageURL } from "./media-url";
import { MaterialImage } from "./material-image";
import { MaterialSource } from "./material-source";
import {
  tableExtensions,
  TableTools,
  pasteTabularText,
} from "./material-table";
const MaterialPreview = lazy(async () => ({
  default: (await import("./material-preview")).MaterialPreview,
}));
import type { PublishedMaterial } from "./page-data";

const icons: Record<string, typeof Bold> = {
  Абзац: Pilcrow,
  "Перенос строки": CornerDownLeft,
  H2: Heading2,
  H3: Heading3,
  Жирный: Bold,
  Курсив: Italic,
  "По центру": AlignCenter,
  Цитата: Quote,
  Список: List,
  Нумерация: ListOrdered,
  Ссылка: Link,
  Изображение: ImagePlus,
  "Вставить таблицу": Table2,
  Очистить: RemoveFormatting,
  Отменить: Undo2,
  Повторить: Redo2,
};
const center = Node.create({
  name: "center",
  group: "block",
  content: "block+",
  parseHTML: () => [{ tag: "center" }],
  renderHTML: () => ["center", 0],
});
const extensions = [
  StarterKit.configure({
    heading: { levels: [2, 3] },
    code: false,
    codeBlock: false,
    horizontalRule: false,
    strike: false,
    link: {
      openOnClick: false,
      autolink: false,
      HTMLAttributes: { target: null, rel: null, class: null },
    },
  }),
  ...tableExtensions,
  Image.extend({
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement("img");
        dom.referrerPolicy = "no-referrer";
        const src = materialImageURL(node.attrs.src);
        if (src) dom.src = src;
        dom.alt = node.attrs.alt;
        return { dom };
      };
    },
    addAttributes() {
      return { src: { default: null }, alt: { default: "" } };
    },
    parseHTML() {
      return [
        {
          tag: "img[src]",
          getAttrs: (el) =>
            materialImageURL(el.getAttribute("src")) ? {} : false,
        },
      ];
    },
  }),
  center,
];
function editableHTML(value: string) {
  if (/<[a-z]/i.test(value)) return value.replaceAll("<p><br></p>", "<p></p>");
  const text = value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/\r?\n/g, "<br>");
  return "<p>" + text + "</p>";
}
function editorHTML(editor: Editor) {
  const html = editor.getHTML();
  // Preserve blank lines before another block, without filling empty cells or
  // the trailing paragraph ProseMirror provides after tables and images.
  return html === "<p></p>"
    ? ""
    : html.replace(/<p><\/p>(?=<[a-z])/g, "<p><br></p>");
}
export function MaterialEditor({
  canUpload = true,
  article,
  page,
  title,
  value,
  onChange,
}: {
  canUpload?: boolean;
  value: string;
  article?: PublishedMaterial;
  page?: PublishedMaterial;
  title?: string;
  onChange: (value: string) => void;
}) {
  const [source, setSource] = useState(false),
    [preview, setPreview] = useState(false),
    [dialog, setDialog] = useState(""),
    [url, setURL] = useState(""),
    [error, setError] = useState("");
  const editor = useEditor({
    extensions,
    immediatelyRender: false,
    content: editableHTML(value),
    editorProps: {
      handlePaste: pasteTabularText,
      attributes: {
        role: "textbox",
        "aria-label": "Описание",
        class: "material-input",
      },
    },
    onUpdate: ({ editor }) => onChange(editorHTML(editor)),
  });
  useEffect(() => {
    if (editor && !source && value !== editorHTML(editor))
      editor.commands.setContent(editableHTML(value), { emitUpdate: false });
  }, [value, source, editor]);
  function open(kind: string) {
    setDialog(kind);
    setURL("");
    setError("");
  }
  function insert() {
    if (!editor) return;
    if (
      dialog === "link" &&
      /^(https?:\/\/|mailto:|tel:|\/(?!\/))/i.test(url) &&
      !/[\\\s]/.test(url)
    ) {
      if (editor.state.selection.empty)
        editor
          .chain()
          .focus()
          .insertContent({
            type: "text",
            text: url,
            marks: [{ type: "link", attrs: { href: url } }],
          })
          .run();
      else editor.chain().focus().setLink({ href: url }).run();
    } else {
      setError("Проверьте адрес ссылки.");
      return;
    }
    setDialog("");
  }
  return (
    <fieldset className="material-editor">
      <legend>Содержание</legend>
      <button
        type="button"
        aria-pressed={source}
        onClick={() => {
          setSource(!source);
          setDialog("");
        }}
      >
        <Code2 size={15} /> Исходный HTML
      </button>
      {source ? (
        <MaterialSource value={value} onChange={onChange} />
      ) : (
        <>
          {editor && (
            <div
              className="material-toolbar"
              role="group"
              aria-label="Форматирование"
            >
              {Object.entries({
                Абзац: () => editor.chain().focus().setParagraph().run(),
                "Перенос строки": () =>
                  editor.chain().focus().setHardBreak().run(),
                H2: () =>
                  editor.chain().focus().toggleHeading({ level: 2 }).run(),
                H3: () =>
                  editor.chain().focus().toggleHeading({ level: 3 }).run(),
                Жирный: () => editor.chain().focus().toggleBold().run(),
                Курсив: () => editor.chain().focus().toggleItalic().run(),
                "По центру": () =>
                  editor.chain().focus().toggleWrap("center").run(),
                Цитата: () => editor.chain().focus().toggleBlockquote().run(),
                Список: () => editor.chain().focus().toggleBulletList().run(),
                Нумерация: () =>
                  editor.chain().focus().toggleOrderedList().run(),
                Ссылка: () => open("link"),
                Изображение: () => open("image"),
                "Вставить таблицу": () =>
                  editor
                    .chain()
                    .focus()
                    .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                    .run(),
                Очистить: () =>
                  editor.chain().focus().clearNodes().unsetAllMarks().run(),
                Отменить: () => editor.chain().focus().undo().run(),
                Повторить: () => editor.chain().focus().redo().run(),
              }).map(([label, command]) => {
                const Icon = icons[label];
                return (
                  <button
                    type="button"
                    key={label}
                    aria-label={label}
                    title={
                      label === "Перенос строки"
                        ? "Перенос строки (Shift+Enter)"
                        : label
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={command}
                  >
                    <Icon size={17} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
          {editor && <TableTools editor={editor} />}
          {dialog === "image" && editor && (
            <MaterialImage
              editor={editor}
              canUpload={canUpload}
              close={() => setDialog("")}
            />
          )}
          {dialog === "link" && (
            <div>
              <label>
                Адрес
                <input value={url} onChange={(e) => setURL(e.target.value)} />
              </label>
              <button type="button" onClick={insert}>
                Вставить
              </button>
              <button type="button" onClick={() => setDialog("")}>
                Закрыть
              </button>
              <span role="status">{error}</span>
            </div>
          )}
          <EditorContent editor={editor} />
          <small>Enter — новый абзац · Shift+Enter — перенос строки</small>
        </>
      )}
      <button
        type="button"
        aria-expanded={preview}
        onClick={() => setPreview(!preview)}
      >
        <Eye size={15} /> Предпросмотр
      </button>
      {preview && (
        <Suspense fallback={<p>Загрузка предпросмотра…</p>}>
          <MaterialPreview
            value={value}
            article={article}
            page={page}
            title={title}
          />
        </Suspense>
      )}
    </fieldset>
  );
}
