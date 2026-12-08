-- +goose Up
CREATE TABLE catalog.photo_uploads (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 product_id uuid NOT NULL REFERENCES catalog.products(product_id) ON DELETE CASCADE,
 sku text NOT NULL,
 source_name text NOT NULL,
 source_hash text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','failed')),
 error_message text NOT NULL DEFAULT '',
 attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(product_id,sku,source_hash)
);
CREATE INDEX photo_uploads_pending ON catalog.photo_uploads(available_at,created_at) WHERE status='pending';
-- +goose StatementBegin
DO $$ BEGIN
 EXECUTE format('GRANT SELECT, INSERT, UPDATE ON catalog.photo_uploads TO %I',current_database() || '_catalog');
END $$;
-- +goose StatementEnd
-- +goose Down
DROP TABLE catalog.photo_uploads;
