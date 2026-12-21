-- +goose Up
CREATE TABLE requests.notification_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('request', 'release')),
    subject text NOT NULL,
    revision text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (kind, subject),
    CHECK ((kind = 'request' AND revision IS NULL) OR
           (kind = 'release' AND revision IS NOT NULL))
);

-- Only explicit subscriptions add external channels to the default web delivery.
CREATE TABLE requests.notification_subscriptions (
    username text NOT NULL REFERENCES requests.admin_users(username),
    kind text NOT NULL CHECK (kind IN ('request', 'release')),
    channel text NOT NULL CHECK (channel IN ('email', 'telegram')),
    PRIMARY KEY (username, kind, channel)
);

CREATE TABLE requests.notification_deliveries (
    event_id uuid NOT NULL REFERENCES requests.notification_events(id) ON DELETE CASCADE,
    username text NOT NULL REFERENCES requests.admin_users(username),
    channel text NOT NULL CHECK (channel IN ('web', 'email', 'telegram')),
    delivered_at timestamptz,
    read_at timestamptz,
    PRIMARY KEY (event_id, username, channel),
    CHECK (read_at IS NULL OR delivered_at IS NOT NULL)
);
CREATE INDEX notification_inbox ON requests.notification_deliveries
    (username, delivered_at DESC, event_id DESC) WHERE channel = 'web';
CREATE INDEX notification_unread ON requests.notification_deliveries
    (username, delivered_at) WHERE channel = 'web' AND read_at IS NULL;

-- Apply the same access and retention rules to the bell, list and read actions.
CREATE VIEW requests.web_notifications AS
    SELECT d.username, e.id, e.kind, e.subject, d.delivered_at AS created_at, d.read_at,
           ''::text AS device, ''::text AS ip
    FROM requests.notification_deliveries d
    JOIN requests.notification_events e ON e.id = d.event_id
    JOIN requests.admin_users u ON u.username = d.username
    WHERE d.channel = 'web' AND d.delivered_at > now() - interval '90 days'
      AND u.active AND (e.kind = 'release' OR u.role IN ('admin', 'operator'))
    UNION ALL
    SELECT username, notice_id, 'login', '', created_at, read_at, device, coalesce(host(peer_ip), '')
    FROM requests.login_notices WHERE created_at > now() - interval '90 days';

-- +goose StatementBegin
DO $$ BEGIN
    EXECUTE format('GRANT SELECT ON requests.notification_subscriptions TO %I', current_database() || '_requests');
    EXECUTE format('GRANT SELECT, INSERT ON requests.notification_events TO %I', current_database() || '_requests');
    EXECUTE format('GRANT SELECT, INSERT, UPDATE (read_at) ON requests.notification_deliveries TO %I', current_database() || '_requests');
    EXECUTE format('GRANT SELECT ON requests.web_notifications TO %I', current_database() || '_requests');
END $$;
-- +goose StatementEnd
