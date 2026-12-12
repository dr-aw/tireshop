-- +goose Up
CREATE TABLE requests.expenses (
    expense_id uuid PRIMARY KEY,
    spent_on date NOT NULL,
    amount_rub bigint NOT NULL CHECK (amount_rub BETWEEN 1 AND 9007199254740991),
    category text NOT NULL CHECK (category IN ('purchase','shipping','rent','payroll','advertising','fees','other')),
    comment text NOT NULL DEFAULT '' CHECK (length(comment) <= 1000),
    author text NOT NULL REFERENCES requests.admin_users(username),
    created_at timestamptz NOT NULL DEFAULT now(),
    cancelled_at timestamptz,
    cancelled_by text REFERENCES requests.admin_users(username),
    reason text NOT NULL DEFAULT '',
    CHECK ((cancelled_at IS NULL AND cancelled_by IS NULL AND reason = '')
        OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND length(btrim(reason)) BETWEEN 1 AND 500))
);
CREATE INDEX expenses_by_date ON requests.expenses(spent_on DESC,created_at DESC,expense_id DESC);
CREATE INDEX completed_sales_by_date ON requests.requests(sold_at) WHERE status='delivered';

-- +goose StatementBegin
DO $$ BEGIN
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (cancelled_at, cancelled_by, reason) ON requests.expenses TO %I',
        current_database() || '_requests');
END $$;
-- +goose StatementEnd
