import { $ } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const roots = ["README.md", "AGENTS.md", "PLANS.md"];

export function unreachable(pages) {
  const seen = new Set(roots);
  for (const page of seen) {
    if (!pages.has(page)) continue;
    Bun.markdown.render(pages.get(page), {
      link(_, { href }) {
        let path = href.split(/[?#]/, 1)[0];
        if (!path || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(path)) return "";
        const base = path.startsWith("/") ? "." : dirname(page);
        try {
          path = decodeURIComponent(path);
        } catch {
          // A literal percent sign can be part of a Markdown filename.
        }
        const target = join(base, path);
        if (pages.has(target)) seen.add(target);
        else if (pages.has(join(target, "README.md")))
          seen.add(join(target, "README.md"));
        return "";
      },
    });
  }
  return [...pages.keys()].filter((page) => !seen.has(page));
}

if (import.meta.main) {
  // Include new files before staging, but skip ignored files and local deletions.
  const paths =
    await $`git ls-files -z --cached --others --exclude-standard -- '*.md' '*.markdown'`.text();
  const files = paths.split("\0").filter((path) => path && existsSync(path));
  const markdown = await $`rumdl check --no-cache -- ${files}`.nothrow();
  const prose = await $`vale --no-global -- ${files}`.nothrow();
  if (markdown.exitCode || prose.exitCode) process.exitCode = 1;
  const pages = new Map(
    files.map((path) => [path, readFileSync(path, "utf8")]),
  );
  for (const path of unreachable(pages)) {
    console.error(
      `${path}: нет пути из ${roots.join(", ")}. Добавьте ссылку или удалите устаревший документ.`,
    );
    process.exitCode = 1;
  }
}
