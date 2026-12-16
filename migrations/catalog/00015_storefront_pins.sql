-- +goose Up
CREATE TABLE catalog.storefront_order (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);
INSERT INTO catalog.storefront_order DEFAULT VALUES;

CREATE TABLE catalog.storefront_pins (
    product_id uuid PRIMARY KEY REFERENCES catalog.products(product_id) ON DELETE CASCADE,
    position integer NOT NULL UNIQUE CHECK (position > 0)
);

-- +goose StatementBegin
DO $$ BEGIN
    EXECUTE format('GRANT SELECT, UPDATE (version) ON catalog.storefront_order TO %I', current_database() || '_catalog');
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON catalog.storefront_pins TO %I', current_database() || '_catalog');
END $$;
-- +goose StatementEnd

-- +goose Down
DROP TABLE catalog.storefront_pins, catalog.storefront_order;
