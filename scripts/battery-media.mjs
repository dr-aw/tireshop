// One-off preparation of the reviewed АКБ v1.1 photo folders.
// Read catalog-audit output, never execute any workbook content.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const sharp = createRequire(
  new URL("../frontend/package.json", import.meta.url),
)("sharp");
sharp.concurrency(2);
const [audit, source, output] = process.argv.slice(2);
if (!output) throw Error("Expected audit.json PHOTO_ROOT NEW_OUTPUT_DIRECTORY");
const [book] = JSON.parse(await fs.readFile(audit, "utf8"));
const rows = book.sheets[0].rows
  .slice(1)
  .filter((row) => row.cells.some((c) => c.value));
if (rows.length !== 45) throw Error("Expected 45 battery rows");
const digest = (data) => createHash("sha256").update(data).digest("hex");
const photos = [],
  checksums = [];
// Do not mix a previous batch (or private documents) into the upload.
await fs.mkdir(output);
await fs.mkdir(path.join(output, "upload"));
const folders = new Set(
  (await fs.readdir(source, { withFileTypes: true }))
    .filter((d) => d.isDirectory())
    .map((d) => d.name),
);
for (const [index, row] of rows.entries()) {
  const n = index + 1;
  const [sku, folder] = row.cells.map((c) => c.value);
  if (sku !== "AKB-" + String(n).padStart(4, "0") || !folders.delete(folder))
    throw Error("Unmatched row " + row.number);
  const dir = path.join(source, folder);
  const files = (await fs.readdir(dir, { withFileTypes: true }))
    .filter(
      (f) =>
        f.isFile() && /\.jpe?g$/i.test(f.name) && f.name !== "SoliteGTD.jpg",
    )
    .map((f) => f.name)
    .sort();
  if (
    files.length !== 2 ||
    !files[0].endsWith("-1.jpg") ||
    !files[1].endsWith("-2.jpg")
  )
    throw Error("Unexpected photos for " + sku);
  // Prefer the front view. The second image shows the label or terminals.
  if ([5, 13, 14, 15, 23, 36].includes(n)) files.reverse();
  for (const [position, file] of files.entries()) {
    const bytes = await fs.readFile(path.join(dir, file));
    const sha256 = digest(bytes);
    const prefix = path.join("media", "v4", sku, sha256);
    await fs.mkdir(path.join(output, "upload", prefix), { recursive: true });
    // Several top views have no EXIF orientation and the label is sideways.
    let angle = 0;
    if (position === 1) {
      if (
        n <= 4 ||
        (n >= 7 && n <= 12) ||
        (n >= 16 && n <= 23) ||
        (n >= 26 && n <= 35) ||
        n === 41
      )
        angle = 270;
      if ([24, 43, 44].includes(n)) angle = 90;
      if (n === 25) angle = 180;
    }
    const { data, info } = await sharp(bytes, { limitInputPixels: 24_000_000 })
      .autoOrient()
      .rotate(angle)
      .toColourspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    photos.push({
      sku,
      source_path: folder + "/" + file,
      sha256,
      width,
      height,
    });
    for (const [name, w, h] of [
      ["full", width, height],
      ["catalog", 640, 480],
      ["small", 320, 320],
    ]) {
      const image = sharp(data, { raw: { width, height, channels } });
      if (name !== "full") {
        // Some portrait shots place the product above a large empty floor.
        let focus = 0.5;
        if (position === 0) {
          if (n <= 4 || (n >= 26 && n <= 35)) focus = 0.4;
          if (n === 27) focus = 0.54;
          if ([9, 11, 17, 25, 44].includes(n)) focus = 0.43;
          if (n === 34) focus = 0.32;
        } else if (n === 45) focus = 0.29;
        const cropH = Math.min(height, Math.round((width * h) / w));
        const top = Math.max(
          0,
          Math.min(height - cropH, Math.round(height * focus - cropH / 2)),
        );
        image
          .extract({ left: 0, top, width, height: cropH })
          .resize(w, h, { fit: "cover" });
      }
      const result = await image
        .webp({ quality: name === "full" ? 85 : 80 })
        .toBuffer();
      const meta = await sharp(result).metadata();
      if (
        meta.format !== "webp" ||
        meta.width !== w ||
        meta.height !== h ||
        meta.exif ||
        meta.icc ||
        meta.xmp ||
        meta.iptc
      )
        throw Error("Unexpected WebP for " + sku);
      const key = path.join(prefix, name + ".webp");
      await fs.writeFile(path.join(output, "upload", key), result, {
        flag: "wx",
      });
      checksums.push(digest(result) + "  " + key);
    }
  }
}
if (folders.size) throw Error("Unused photo folders");
await fs.writeFile(
  path.join(output, "gallery.json"),
  JSON.stringify(photos, null, 2) + "\n",
);
await fs.writeFile(
  path.join(output, "SHA256SUMS"),
  checksums.join("\n") + "\n",
);
console.log(
  rows.length +
    " products, " +
    photos.length +
    " photos, " +
    checksums.length +
    " verified WebP files",
);
