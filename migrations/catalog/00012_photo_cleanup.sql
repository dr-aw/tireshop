-- +goose Up
CREATE TABLE catalog.photo_cleanup (
 prefix text PRIMARY KEY,
 attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX photo_cleanup_available ON catalog.photo_cleanup(available_at, prefix);
-- +goose StatementBegin
DO $$ BEGIN
 EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.photo_cleanup TO %I',current_database() || '_catalog');
 EXECUTE format('GRANT DELETE ON catalog.initial_product_photos TO %I',current_database() || '_catalog');
END $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 EXECUTE format('REVOKE DELETE ON catalog.initial_product_photos FROM %I',current_database() || '_catalog');
END $$;
-- +goose StatementEnd
DROP TABLE catalog.photo_cleanup;
