// Emit a psql transaction. By default the preview rolls back after validation.
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
const sharp = createRequire(
  new URL("../frontend/package.json", import.meta.url),
)("sharp");
const [manifest, mode = "--preview"] = process.argv.slice(2);
if (!manifest || !["--preview", "--apply"].includes(mode)) {
  throw Error("Expected gallery.json [--preview|--apply]");
}
const entries = JSON.parse(await fs.readFile(manifest, "utf8"));
if (!entries.length) throw Error("Empty gallery inventory");
const inventory = [];
for (const photo of entries) {
  const { sku, position, source, source_sha256 } = photo;
  if (
    !/^[\w-]+$/.test(sku) ||
    path.basename(path.dirname(source)) !== sku ||
    !/^[a-f0-9]{64}$/.test(source_sha256) ||
    !Number.isSafeInteger(position) ||
    position < 0
  )
    throw Error("Invalid photo inventory entry: " + source);
  const full = `/media/v4/${sku}/${source_sha256}/full.webp`;
  if (photo.full !== full) throw Error("Unexpected full path: " + source);
  const { format, width, height } = await sharp(
    path.join(path.dirname(manifest), full),
  ).metadata();
  if (format !== "webp" || !width || !height)
    throw Error("Invalid WebP: " + source);
  inventory.push({
    sku,
    position,
    source_path: source,
    source_sha256,
    width,
    height,
  });
}
const data = Buffer.from(JSON.stringify(inventory)).toString("base64");
console.log(`\\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE catalog.products, catalog.product_images IN SHARE ROW EXCLUSIVE MODE;
\\set inventory '${data}'
SELECT EXISTS (SELECT FROM catalog.initial_product_photos) AS initialized \\gset
\\if :initialized
SELECT set_config('tireshop.photo_inventory', convert_from(decode(:'inventory','base64'),'UTF8'), true) IS NOT NULL AS loaded;
DO $$ BEGIN
 IF EXISTS (WITH incoming AS (SELECT * FROM jsonb_populate_recordset(null::catalog.initial_product_photos, current_setting('tireshop.photo_inventory')::jsonb)) (TABLE incoming EXCEPT TABLE catalog.initial_product_photos)
   UNION ALL (TABLE catalog.initial_product_photos EXCEPT TABLE incoming)) THEN
   RAISE EXCEPTION 'Different photo inventory already initialized';
 END IF;
END $$;
\\else
INSERT INTO catalog.initial_product_photos SELECT * FROM jsonb_populate_recordset(null::catalog.initial_product_photos,convert_from(decode(:'inventory','base64'),'UTF8')::jsonb);
DELETE FROM catalog.product_images;
UPDATE catalog.products SET exchange_photo_text=NULL WHERE exchange_photo_text IS NOT NULL;
INSERT INTO catalog.product_images(product_id,position,source_path,source_sha256,webp_path,width,height)
 SELECT p.product_id,i.position,i.source_path,i.source_sha256,
 '/media/v4/' || i.sku || '/' || i.source_sha256 || '/full.webp',i.width,i.height
 FROM catalog.initial_product_photos i JOIN catalog.products p USING (sku);
\\endif
SELECT count(*) AS photos, count(DISTINCT sku) AS folders FROM catalog.initial_product_photos;
SELECT count(*) AS linked_images, count(DISTINCT product_id) AS linked_products FROM catalog.product_images;
${mode === "--apply" ? "COMMIT" : "ROLLBACK"};`);
