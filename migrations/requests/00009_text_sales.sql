-- +goose Up
-- A text sale has one snapshot with no catalog ID. Keep the original
-- uniqueness guarantee for catalog lines, including existing requests.
ALTER TABLE requests.request_items
    DROP CONSTRAINT request_items_pkey,
    ALTER COLUMN product_id DROP NOT NULL,
    ADD COLUMN item_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ADD UNIQUE NULLS NOT DISTINCT (request_id, product_id);
