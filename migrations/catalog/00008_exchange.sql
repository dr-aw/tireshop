-- +goose Up
SET LOCAL lock_timeout = '5s';
ALTER TABLE catalog.products ADD COLUMN exchange_photo_text text;

CREATE TABLE catalog.exchange_publications (
 publication_id uuid PRIMARY KEY,
 command_hash text NOT NULL,
 published_at timestamptz NOT NULL DEFAULT now()
);

-- Attribute and gallery writers must invalidate previously reviewed snapshots.
-- +goose StatementBegin
CREATE FUNCTION catalog.exchange_child_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN
  RETURN NULL;
 END IF;
 UPDATE catalog.products
 SET version = version + 1,
     exchange_photo_text = CASE WHEN TG_TABLE_NAME = 'product_images' THEN NULL ELSE exchange_photo_text END
 WHERE product_id = NEW.product_id OR product_id = OLD.product_id;
 RETURN NULL;
END $$;
-- +goose StatementEnd
CREATE TRIGGER exchange_tyre_version AFTER INSERT OR UPDATE OR DELETE ON catalog.tyre_specs
 FOR EACH ROW EXECUTE FUNCTION catalog.exchange_child_version();
CREATE TRIGGER exchange_wheel_version AFTER INSERT OR UPDATE OR DELETE ON catalog.wheel_specs
 FOR EACH ROW EXECUTE FUNCTION catalog.exchange_child_version();
CREATE TRIGGER exchange_image_version AFTER INSERT OR UPDATE OR DELETE ON catalog.product_images
 FOR EACH ROW EXECUTE FUNCTION catalog.exchange_child_version();

-- +goose StatementBegin
CREATE FUNCTION catalog.exchange_product_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF NEW IS DISTINCT FROM OLD AND NEW.version <= OLD.version THEN
  NEW.version := OLD.version + 1;
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER exchange_product_version BEFORE UPDATE ON catalog.products
 FOR EACH ROW EXECUTE FUNCTION catalog.exchange_product_version();

-- +goose StatementBegin
DO $$ BEGIN
 EXECUTE format('GRANT SELECT, INSERT ON catalog.exchange_publications TO %I',current_database() || '_catalog');
END $$;
-- +goose StatementEnd
