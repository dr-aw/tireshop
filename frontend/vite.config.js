import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const project = new URL("../", import.meta.url);
const notes = execFileSync("bash", ["scripts/release-notes.sh", "--history"], {
  cwd: project,
  encoding: "utf8",
});

function releaseDates() {
  if (process.env.STOREFRONT_RELEASE_DATES)
    return JSON.parse(process.env.STOREFRONT_RELEASE_DATES);
  // Local builds can use annotated release tags without contacting GitHub.
  const tags = spawnSync(
    "git",
    [
      "for-each-ref",
      "--format=%(refname:strip=2) %(taggerdate:iso-strict)",
      "refs/tags/v*",
    ],
    { cwd: project, encoding: "utf8" },
  );
  if (tags.status !== 0) return {};
  return Object.fromEntries(
    tags.stdout
      .trim()
      .split("\n")
      .map((line) => line.split(" ")),
  );
}
const dates = releaseDates();
const builtAt = new Date().toISOString();

// The CLI is versioned by mise. API targets can be replaced by the test harness.
export default {
  // Avoid a dependency discovery reload when the editor opens its first preview.
  optimizeDeps: { include: ["react-dom/server"] },
  define: {
    __APP_RELEASES__: JSON.stringify(
      notes
        .trimEnd()
        .split(/^## /m)
        .slice(1)
        .map((section, index) => {
          const [version, ...lines] = section.trimEnd().split("\n");
          const published = dates["v" + version];
          return {
            version,
            changes: lines.map((line) => line.slice(2)),
            date: published || (index === 0 ? builtAt : undefined),
            published: !!published,
          };
        }),
    ),
    __PUBLIC_MEDIA_BASE__: JSON.stringify(
      process.env.VITE_MEDIA_BASE_URL || "",
    ),
  },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        information: fileURLToPath(
          new URL("./information.html", import.meta.url),
        ),
        administrator: fileURLToPath(
          new URL("./administrator.html", import.meta.url),
        ),
      },
    },
  },
  server: {
    allowedHosts: ["dev"],
    proxy: {
      "/api/admin/exchange":
        process.env.EXCHANGE_PROXY_TARGET || "http://127.0.0.1:8083",
      "/api/admin/materials":
        process.env.CATALOG_PROXY_TARGET || "http://127.0.0.1:8081",
      "/api/admin/products":
        process.env.CATALOG_PROXY_TARGET || "http://127.0.0.1:8081",
      "/api/admin":
        process.env.REQUESTS_PROXY_TARGET || "http://127.0.0.1:8082",
      "/api/products":
        process.env.CATALOG_PROXY_TARGET || "http://127.0.0.1:8081",
      "/api/requests":
        process.env.REQUESTS_PROXY_TARGET || "http://127.0.0.1:8082",
    },
  },
};
