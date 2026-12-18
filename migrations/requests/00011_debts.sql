-- +goose Up
CREATE TABLE requests.debts (
    debt_id uuid PRIMARY KEY,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    debtor text NOT NULL CHECK (length(btrim(debtor)) BETWEEN 1 AND 200),
    contact text NOT NULL CHECK (length(contact) <= 200),
    note text NOT NULL CHECK (length(note) <= 2000),
    balance_rub bigint NOT NULL CHECK (balance_rub BETWEEN 0 AND 9007199254740991),
    opened_on date NOT NULL,
    due_on date CHECK (due_on >= opened_on),
    request_id uuid UNIQUE REFERENCES requests.requests(request_id),
    author text NOT NULL REFERENCES requests.admin_users(username),
    updated_by text NOT NULL REFERENCES requests.admin_users(username),
    updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    create_hash bytea NOT NULL CHECK (octet_length(create_hash) = 32)
);

CREATE INDEX debts_by_status_and_due ON requests.debts ((balance_rub > 0) DESC, due_on, opened_on DESC, debt_id);
CREATE INDEX debts_by_opened_on ON requests.debts(opened_on);

-- +goose StatementBegin
DO $$ BEGIN
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (version, debtor, contact, note, balance_rub, opened_on, due_on, updated_by, updated_at) ON requests.debts TO %I',
        current_database() || '_requests');
END $$;
-- +goose StatementEnd
