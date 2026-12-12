-- +goose Up
ALTER TABLE requests.requests
    ALTER COLUMN customer_name DROP NOT NULL,
    ALTER COLUMN phone DROP NOT NULL,
    ADD COLUMN channel text NOT NULL DEFAULT 'site' CHECK (channel IN ('site','direct','marketplace')),
    ADD COLUMN marketplace text NOT NULL DEFAULT '' CHECK (length(marketplace) <= 100),
    ADD COLUMN seller text NOT NULL DEFAULT '',
    ADD COLUMN sold_at timestamptz,
    ADD CONSTRAINT sale_origin CHECK (
        (channel = 'site' AND customer_name IS NOT NULL AND phone IS NOT NULL AND seller = '')
        OR (channel <> 'site' AND seller <> '' AND sold_at IS NOT NULL AND status IN ('delivered','cancelled'))
    ),
    ADD CONSTRAINT marketplace_name CHECK ((channel = 'marketplace') = (marketplace <> ''));

-- Use the first recorded completion, even for sales subsequently cancelled.
UPDATE requests.requests r SET sold_at = h.completed
FROM (
    SELECT request_id, min(created_at) AS completed FROM requests.request_history
    WHERE after_snapshot->>'status' = 'delivered'
    GROUP BY request_id
) h WHERE r.request_id = h.request_id;
