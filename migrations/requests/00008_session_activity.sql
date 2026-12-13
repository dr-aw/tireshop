-- +goose Up
ALTER TABLE requests.admin_sessions
    ADD COLUMN session_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    ADD COLUMN signed_in_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN last_active_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN device text NOT NULL DEFAULT 'Устройство неизвестно',
    ADD COLUMN peer_ip inet;

-- Older sessions had a fixed 72-hour lifetime and no activity history.
-- Use login as the last known action. Never extend an existing session.
UPDATE requests.admin_sessions
SET signed_in_at = expires_at - interval '72 hours',
    last_active_at = expires_at - interval '72 hours',
    expires_at = expires_at - interval '68 hours';

-- Keep the existing expires_at contract, including change_account and
-- servers still on the previous release during rollout.
-- +goose StatementBegin
CREATE FUNCTION requests.session_deadline() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        NEW.expires_at := NEW.signed_in_at + interval '32 hours';
    END IF;
    NEW.expires_at := least(NEW.signed_in_at + interval '32 hours',
                            NEW.last_active_at + interval '4 hours',
                            NEW.expires_at);
    RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER session_deadline BEFORE INSERT OR UPDATE OF last_active_at
ON requests.admin_sessions FOR EACH ROW EXECUTE FUNCTION requests.session_deadline();
CREATE INDEX sessions_by_owner ON requests.admin_sessions(username, expires_at);

CREATE TABLE requests.login_notices (
    notice_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text NOT NULL REFERENCES requests.admin_users(username),
    browser_hash bytea NOT NULL CHECK (octet_length(browser_hash) = 32),
    device text NOT NULL,
    peer_ip inet,
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz,
    UNIQUE (username, browser_hash)
);
CREATE INDEX login_notices_by_date ON requests.login_notices(created_at);
-- +goose StatementBegin
DO $$ BEGIN
    EXECUTE format('GRANT UPDATE (last_active_at) ON requests.admin_sessions TO %I',current_database() || '_requests');
    EXECUTE format('GRANT SELECT,INSERT,DELETE,UPDATE (read_at) ON requests.login_notices TO %I',current_database() || '_requests');
END $$;
-- +goose StatementEnd
