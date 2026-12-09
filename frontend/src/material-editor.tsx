import {
  Pilcrow,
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
  RemoveFormatting,
  Undo2,
  Redo2,
  Code2,
  Eye,
} from "lucide-react";
import { Suspense, lazy, useState, useEffect } from "react";
import { Node } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { materialImageURL } from "./media-url";
const MaterialPreview = lazy(async () => ({
  default: (await import("./material-preview")).MaterialPreview,
}));
import type { PublishedMaterial } from "./page-data";

const icons: Record<string, typeof Bold> = {
  Абзац: Pilcrow,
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
  Image.extend({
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
  if (/<[a-z]/i.test(value)) return value;
  return value
    .split(/\r?\n/)
    .map(
      (line) =>
        "<p>" +
        line
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;") +
        "</p>",
    )
    .join("");
}
export function MaterialEditor({
  article,
  page,
  title,
  value,
  onChange,
}: {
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
    [alt, setAlt] = useState(""),
    [error, setError] = useState("");
  const editor = useEditor({
    extensions,
    immediatelyRender: false,
    content: editableHTML(value),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": "Описание",
        class: "material-input",
      },
    },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? "" : editor.getHTML()),
  });
  useEffect(() => {
    if (editor && !source && value !== (editor.isEmpty ? "" : editor.getHTML()))
      editor.commands.setContent(editableHTML(value), { emitUpdate: false });
  }, [value, source, editor]);
  function open(kind: string) {
    setDialog(kind);
    setURL("");
    setAlt("");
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
    } else if (dialog === "image" && materialImageURL(url))
      editor.chain().focus().setImage({ src: url, alt }).run();
    else {
      setError(
        "Проверьте адрес. Для изображения укажите прямую HTTPS-ссылку на файл или путь /media/.",
      );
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
        <textarea
          rows={10}
          aria-label="Исходный HTML"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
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
                    title={label}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={command}
                  >
                    <Icon size={17} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
          {dialog && (
            <div>
              <label>
                Адрес
                <input value={url} onChange={(e) => setURL(e.target.value)} />
              </label>
              {dialog === "image" && (
                <label>
                  Описание изображения
                  <input value={alt} onChange={(e) => setAlt(e.target.value)} />
                </label>
              )}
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
