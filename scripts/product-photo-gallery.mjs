// Build the initial gallery from the conversion manifest and a local SKU/ID export.
import fs from "node:fs/promises";
import path from "node:path";

const [manifest, products, destination] = process.argv.slice(2);
if (!destination)
  throw Error("Expected manifest.json products.tsv output.json");
const ids = new Map(
  (await fs.readFile(products, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => line.split("\t")),
);
const groups = new Map();
for (const { file, hash } of JSON.parse(await fs.readFile(manifest, "utf8"))) {
  const sku = path.basename(path.dirname(file));
  const suffix = path.basename(file).match(/-(\d+)(?:\.jpe?g)+$/i);
  const prefix = `/media/v4/${sku}/${hash}/`;
  const entries = groups.get(sku) ?? [];
  entries.push({
    sku,
    dev_product_id: ids.get(sku) ?? null,
    source: file,
    source_sha256: hash,
    file_number: suffix ? Number(suffix[1]) : null,
    full: prefix + "full.webp",
    catalog: prefix + "catalog.webp",
    small: prefix + "small.webp",
  });
  groups.set(sku, entries);
}
const gallery = [];
for (const entries of groups.values()) {
  entries.sort(
    (a, b) =>
      (a.file_number ?? Infinity) - (b.file_number ?? Infinity) ||
      a.source.localeCompare(b.source, "en"),
  );
  entries.forEach((entry, position) => gallery.push({ ...entry, position }));
}
await fs.writeFile(destination, JSON.stringify(gallery, null, 2) + "\n");
