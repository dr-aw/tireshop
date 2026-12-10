-- +goose Up
ALTER TABLE catalog.materials ADD COLUMN settings jsonb;

CREATE TABLE catalog.material_history (
 slug text NOT NULL REFERENCES catalog.materials(slug),
 version bigint NOT NULL,
 actor text,
 created_at timestamptz,
 action text NOT NULL CHECK (action IN ('baseline', 'draft', 'publish', 'withdraw')),
 title text NOT NULL,
 summary text NOT NULL,
 body text NOT NULL,
 settings jsonb,
 PRIMARY KEY (slug, version)
);

INSERT INTO catalog.material_history(slug,version,action,title,summary,body,settings)
SELECT slug,version,'baseline',title,summary,body,settings FROM catalog.materials;

-- +goose StatementBegin
DO $$ BEGIN
 EXECUTE format('GRANT SELECT, INSERT ON catalog.material_history TO %I',current_database() || '_catalog');
END $$;
-- +goose StatementEnd

-- +goose Down
DROP TABLE catalog.material_history;
UPDATE catalog.materials SET published=published-'settings' WHERE published ? 'settings';
ALTER TABLE catalog.materials DROP COLUMN settings;
