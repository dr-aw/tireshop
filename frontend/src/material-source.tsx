import { Parser } from "htmlparser2";
import { useRef, useState } from "react";

const blocks = new Set(
  "p div h2 h3 ul ol li blockquote center table thead tbody tfoot tr th td".split(
    " ",
  ),
);
type Tag = {
  name: string;
  from: number;
  to: number;
  closing: boolean;
  depth: number;
};

// Use original source ranges so editing never re-encodes text or attributes.
function tagsIn(html: string) {
  const tags: Tag[] = [];
  let depth = 0;
  const parser = new Parser({
    onopentag(name, _, implied) {
      if (!implied) record(name, false);
      depth++;
    },
    onclosetag(name, implied) {
      depth--;
      if (!implied) record(name, true);
    },
  });
  function record(name: string, closing: boolean) {
    tags.push({
      name,
      from: parser.startIndex,
      to: parser.endIndex + 1,
      closing,
      depth,
    });
  }
  parser.end(html);
  return tags;
}

function blockBoundary(left: Tag, right: Tag) {
  // Tiptap places images between paragraphs, but source HTML can also use inline images.
  if (left.name === "img" || right.name === "img")
    return (
      left.depth === right.depth &&
      (blocks.has(left.name) || blocks.has(right.name))
    );
  return (
    blocks.has(left.name) &&
    blocks.has(right.name) &&
    (left.closing || !right.closing)
  );
}

function layout(html: string, indent: boolean) {
  let result = "",
    end = 0;
  let previous: Tag | undefined;
  for (const tag of tagsIn(html)) {
    const gap = html.slice(end, tag.from);
    // Only whitespace between blocks is disposable. Keep inline spaces and empty paragraphs.
    if (previous && blockBoundary(previous, tag) && /^[ \t\r\n]*$/.test(gap)) {
      if (indent) result += "\n" + "  ".repeat(Math.min(tag.depth, 40));
    } else result += gap;
    result += html.slice(tag.from, tag.to);
    end = tag.to;
    previous = tag;
  }
  return result + html.slice(end);
}

function Highlight({ html }: { html: string }) {
  const parts = [];
  let end = 0;
  for (const { from, to } of tagsIn(html)) {
    parts.push(
      html.slice(end, from),
      <span key={from}>{html.slice(from, to)}</span>,
    );
    end = to;
  }
  return (
    <>
      {parts}
      {html.slice(end)}
      {"\n"}
    </>
  );
}

export function MaterialSource({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const mirror = useRef<HTMLPreElement>(null);
  const [draft, setDraft] = useState<{ code: string; raw: string }>();
  const code = draft?.raw === value ? draft.code : layout(value, true);
  return (
    <>
      <button
        type="button"
        onClick={() => setDraft({ code: layout(code, true), raw: value })}
      >
        Форматировать HTML
      </button>
      <div className="material-source">
        <pre aria-hidden="true" tabIndex={-1} ref={mirror}>
          <Highlight html={code} />
        </pre>
        <textarea
          rows={Math.max(10, code.split("\n").length)}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label="Исходный HTML"
          value={code}
          onChange={(e) => {
            const code = e.currentTarget.value;
            const raw = layout(code, false);
            setDraft({ code, raw });
            onChange(raw);
          }}
          onScroll={({ currentTarget }) => {
            if (!mirror.current) return;
            mirror.current.scrollTop = currentTarget.scrollTop;
            mirror.current.scrollLeft = currentTarget.scrollLeft;
          }}
        />
      </div>
    </>
  );
}
