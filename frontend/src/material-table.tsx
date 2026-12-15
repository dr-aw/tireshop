import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@tiptap/extension-table";
import { useEditorState, type Editor } from "@tiptap/react";
import type { EditorView } from "@tiptap/pm/view";
import {
  Plus,
  X,
  Trash2,
  PanelTop,
  FoldHorizontal,
  UnfoldHorizontal,
} from "lucide-react";
import { cellSpan } from "./material-html";

function cellAttributes() {
  return {
    colspan: {
      default: 1,
      parseHTML: (el: HTMLElement) => cellSpan(el.getAttribute("colspan")),
    },
    rowspan: {
      default: 1,
      parseHTML: (el: HTMLElement) => cellSpan(el.getAttribute("rowspan")),
    },
    colwidth: { default: null, rendered: false, parseHTML: () => null },
  };
}

// Keep Office widths, styles and Tiptap's generated colgroup out of saved HTML.
export const tableExtensions = [
  Table.extend({
    renderHTML: () => ["table", ["tbody", 0]],
  }).configure({ View: null }),
  TableRow,
  TableCell.extend({ addAttributes: cellAttributes }),
  TableHeader.extend({ addAttributes: cellAttributes }),
];

export function pasteTabularText(view: EditorView, event: ClipboardEvent) {
  const data = event.clipboardData;
  if (!data || /<(?:table|tr|td|th)\b/i.test(data.getData("text/html")))
    return false;
  const text = data.getData("text/plain");
  if (text.length > 24000) return false;
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  // Some PDF viewers keep columns as runs of spaces instead of tabs.
  const tabs = text.includes("\t");
  if (!tabs && (lines.length < 2 || !text.includes("  "))) return false;
  const rows = lines.map((line) =>
    tabs ? line.split("\t") : line.trim().split(/ {2,}/),
  );
  if (rows[0].length < 2 || rows.some((row) => row.length !== rows[0].length))
    return false;
  const table = document.createElement("table");
  for (const values of rows) {
    const row = table.insertRow();
    for (const value of values) row.insertCell().textContent = value;
  }
  // Use the same ProseMirror paste handler inside an existing table.
  return view.pasteHTML(table.outerHTML);
}

const commands = [
  ["Строка выше", Plus, "addRowBefore"],
  ["Строка ниже", Plus, "addRowAfter"],
  ["Удалить строку", X, "deleteRow"],
  ["Столбец слева", Plus, "addColumnBefore"],
  ["Столбец справа", Plus, "addColumnAfter"],
  ["Удалить столбец", X, "deleteColumn"],
  ["Строка заголовков", PanelTop, "toggleHeaderRow"],
  ["Объединить ячейки", FoldHorizontal, "mergeCells"],
  ["Разделить ячейку", UnfoldHorizontal, "splitCell"],
  ["Удалить таблицу", Trash2, "deleteTable"],
] as const;

export function TableTools({ editor }: { editor: Editor }) {
  const enabled = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor.isActive("table")) return null;
      const can = editor.can();
      return commands.map(([, , command]) => can[command]());
    },
  });
  if (!enabled) return null;
  return (
    <div
      className="material-table-tools"
      role="group"
      aria-label="Редактирование таблицы"
    >
      {commands.map(([name, Icon, command], index) => (
        <button
          type="button"
          key={command}
          disabled={!enabled[index]}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus()[command]().run()}
        >
          <Icon size={14} aria-hidden="true" />
          {name}
        </button>
      ))}
    </div>
  );
}
