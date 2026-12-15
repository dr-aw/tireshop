-- +goose Up
ALTER TABLE catalog.photo_uploads
    ALTER COLUMN product_id DROP NOT NULL,
    ALTER COLUMN sku DROP NOT NULL,
    ADD CONSTRAINT photo_upload_target CHECK ((product_id IS NULL) = (sku IS NULL));

-- A rich-text image can be used in multiple drafts before they have a slug.
CREATE UNIQUE INDEX material_photo_hash ON catalog.photo_uploads(source_hash)
    WHERE product_id IS NULL;

-- +goose Down
DELETE FROM catalog.photo_uploads WHERE product_id IS NULL;
DROP INDEX catalog.material_photo_hash;
ALTER TABLE catalog.photo_uploads
    DROP CONSTRAINT photo_upload_target,
    ALTER COLUMN product_id SET NOT NULL,
    ALTER COLUMN sku SET NOT NULL;
