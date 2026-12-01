-- +goose Up
CREATE TABLE exchange.imports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor text NOT NULL,
 revision bigint NOT NULL DEFAULT 1,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','working','failed','preview','applying','applied')),
 workbook bytea NOT NULL,
 sha256 bytea GENERATED ALWAYS AS (sha256(workbook)) STORED,
 snapshot jsonb,
 lease_until timestamptz,
 attempt bigint NOT NULL DEFAULT 0,
 failure text NOT NULL DEFAULT '',
 draft jsonb NOT NULL DEFAULT '{}',
 selected jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pending_imports ON exchange.imports(created_at) WHERE state IN ('queued','working');
CREATE TABLE exchange.exports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor text NOT NULL,
 snapshot jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
-- +goose StatementBegin
DO $$ BEGIN
 EXECUTE format('GRANT USAGE ON SCHEMA exchange TO %I',current_database() || '_exchange');
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON exchange.imports TO %I',current_database() || '_exchange');
 EXECUTE format('GRANT SELECT,INSERT ON exchange.exports TO %I',current_database() || '_exchange');
END $$;
-- +goose StatementEnd
