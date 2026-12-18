-- +goose Up
CREATE TABLE requests.tasks (
    task_id uuid PRIMARY KEY,
    title text NOT NULL CHECK (length(btrim(title)) > 0 AND length(title) <= 300),
    person text NOT NULL CHECK (length(person) <= 200),
    contact text NOT NULL CHECK (length(contact) <= 200),
    source text NOT NULL CHECK (length(source) <= 100),
    note text NOT NULL CHECK (length(note) <= 2000),
    assigned_on date,
    done boolean NOT NULL,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    author text NOT NULL REFERENCES requests.admin_users(username),
    updated_by text NOT NULL REFERENCES requests.admin_users(username),
    updated_at timestamptz NOT NULL DEFAULT now(),
    creation_hash bytea NOT NULL CHECK (octet_length(creation_hash) = 32)
);
CREATE INDEX tasks_by_day ON requests.tasks(assigned_on) WHERE assigned_on IS NOT NULL;

-- +goose StatementBegin
DO $$ BEGIN
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (title, person, contact, source, note, assigned_on, done, version, updated_by, updated_at) ON requests.tasks TO %I',
        current_database() || '_requests');
END $$;
-- +goose StatementEnd
