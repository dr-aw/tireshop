-- +goose Up
-- Initial CDN inventory also holds photos for SKUs that have not been imported yet.
CREATE TABLE catalog.initial_product_photos (
 sku text NOT NULL,
 position integer NOT NULL CHECK (position >= 0),
 source_path text NOT NULL,
 source_sha256 text NOT NULL,
 width integer NOT NULL CHECK (width > 0),
 height integer NOT NULL CHECK (height > 0),
 PRIMARY KEY (sku, position),
 UNIQUE (sku, source_sha256)
);

-- +goose StatementBegin
CREATE FUNCTION catalog.attach_initial_photos() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF TG_OP = 'UPDATE' AND NEW.sku = OLD.sku THEN RETURN NULL; END IF;
 IF EXISTS (SELECT 1 FROM catalog.product_images WHERE product_id = NEW.product_id) THEN RETURN NULL; END IF;
 INSERT INTO catalog.product_images(product_id,position,source_path,source_sha256,webp_path,width,height)
 SELECT NEW.product_id,position,source_path,source_sha256,
        '/media/v4/' || sku || '/' || source_sha256 || '/full.webp',width,height
 FROM catalog.initial_product_photos WHERE sku = NEW.sku;
 RETURN NULL;
END $$;
-- +goose StatementEnd
CREATE TRIGGER attach_initial_photos AFTER INSERT OR UPDATE OF sku ON catalog.products
 FOR EACH ROW EXECUTE FUNCTION catalog.attach_initial_photos();
-- +goose StatementBegin
DO $$ BEGIN
 EXECUTE format('GRANT SELECT, INSERT ON catalog.initial_product_photos TO %I',current_database() || '_catalog');
END $$;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER attach_initial_photos ON catalog.products;
DROP FUNCTION catalog.attach_initial_photos();
DROP TABLE catalog.initial_product_photos;
