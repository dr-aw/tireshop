-- +goose Up
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE catalog.products
    DROP CONSTRAINT products_kind_check,
    ADD CONSTRAINT products_kind_check CHECK (kind IN ('tyre', 'wheel', 'battery')),
    ADD CONSTRAINT products_battery_sale_unit CHECK (kind <> 'battery' OR units_per_sale = 1);

CREATE TABLE catalog.battery_specs (
    product_id uuid PRIMARY KEY,
    kind text NOT NULL DEFAULT 'battery' CHECK (kind = 'battery'),
    FOREIGN KEY (product_id, kind) REFERENCES catalog.products(product_id, kind) ON DELETE CASCADE,
    capacity_ah integer CHECK (capacity_ah BETWEEN 1 AND 10000),
    starting_current_a integer CHECK (starting_current_a BETWEEN 1 AND 10000),
    polarity text NOT NULL DEFAULT '' CHECK (polarity IN ('', 'Прямая', 'Обратная')),
    case_size text NOT NULL DEFAULT '',
    battery_type text NOT NULL DEFAULT '',
    country text NOT NULL DEFAULT ''
);

-- Materialize the existing column order explicitly. The products table has
-- acquired columns since the view was created, so p.* would shift the projection.
CREATE OR REPLACE VIEW catalog.product_details AS
SELECT p.product_id, p.name, p.unit_price_rub, p.is_available, p.stock, p.version,
       p.sku, p.kind, p.description, p.brand, p.model, p.production_year,
       p.location, p.condition, p.units_per_sale, p.review_notes,
       coalesce(t.size, w.marking, '') AS size,
       coalesce(t.season, '') AS season, t.tread_percent,
       coalesce(t.load_index, '') AS load_index, coalesce(t.speed_index, '') AS speed_index,
       coalesce(t.diameter, w.diameter) AS diameter, w.width_inches AS width, w.offset_mm AS wheel_offset,
       coalesce(w.pcd, '') AS pcd, coalesce(w.wheel_type, '') AS wheel_type, w.center_bore_mm AS center_bore,
       t.width_value AS tyre_width, coalesce(t.width_unit, '') AS tyre_width_unit,
       t.aspect_ratio, t.rim_diameter_inches AS rim_diameter,
       coalesce(t.diameter, w.diameter) AS radius, t.size_key,
       b.capacity_ah, b.starting_current_a, coalesce(b.polarity, '') AS polarity,
       coalesce(b.case_size, '') AS case_size, coalesce(b.battery_type, '') AS battery_type,
       coalesce(b.country, '') AS country
FROM catalog.products p
LEFT JOIN catalog.tyre_specs t USING (product_id)
LEFT JOIN catalog.wheel_specs w USING (product_id)
LEFT JOIN catalog.battery_specs b USING (product_id);

CREATE TRIGGER battery_specs_version AFTER INSERT OR UPDATE OR DELETE ON catalog.battery_specs
    FOR EACH ROW EXECUTE FUNCTION catalog.exchange_child_version();

-- +goose StatementBegin
DO $$ BEGIN
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.battery_specs TO %I', current_database() || '_catalog');
END $$;
-- +goose StatementEnd
