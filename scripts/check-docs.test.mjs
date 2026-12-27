import { expect, test } from "bun:test";
import { unreachable } from "./check-docs.mjs";

test("follow links from each entry point, including references and directory indexes", () => {
  const pages = new Map([
    ["README.md", "[Guide][id]\n\n[id]: docs/guide.md#начало"],
    ["AGENTS.md", "[Rules](rules.md)"],
    ["PLANS.md", "[Plan](docs/plan%201.md)"],
    ["docs/guide.md", "[Back](../README.md) [More](./more/)"],
    ["docs/more/README.md", "[Other](/other.md?view=1)"],
    ["docs/plan 1.md", "[Progress](готово-100%.md)"],
    ["docs/готово-100%.md", ""],
    ["rules.md", ""],
    ["other.md", ""],
  ]);
  expect(unreachable(pages)).toEqual([]);
});

test("ignore examples, remote URLs, self-links and disconnected cycles", () => {
  const pages = new Map([
    [
      "README.md",
      "`[code](a.md)` [external](https://example.org/b.md)\n\n~~~\n[example](c.md)\n~~~",
    ],
    ["a.md", "[B](b.md)"],
    ["b.md", "[A](a.md)"],
    ["c.md", "[C](c.md)"],
  ]);
  expect(unreachable(pages)).toEqual(["a.md", "b.md", "c.md"]);
});

test("Vale loads Guide and the project rules for Russian Markdown", () => {
  const input = [
    "---",
    "type: How-to",
    "---",
    "",
    "# Проверка",
    "",
    "При необходимости слово слово.Пример. Важно отметить, что это тест.",
    "Update the instructions if necessary.",
  ].join("\n");
  const result = Bun.spawnSync(
    ["vale", "--no-global", "--ext=.md", "--path=AGENTS.md", "--output=line"],
    { stdin: Buffer.from(input) },
  );
  expect(result.exitCode).toBe(1);
  const output = result.stdout.toString();
  for (const rule of [
    "Guide.PlainMarkdown",
    "Guide.Verified",
    "Guide.Condition",
    "Vale.Repetition",
    "Tireshop.Condition",
    "Tireshop.Intro",
    "Tireshop.Spacing",
  ]) {
    expect(output).toContain(rule);
  }
});
