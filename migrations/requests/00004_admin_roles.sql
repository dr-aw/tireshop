-- +goose Up
ALTER TABLE requests.admin_users
    DROP CONSTRAINT admin_users_role_check,
    ADD CONSTRAINT admin_users_role_check CHECK (role IN ('admin', 'operator', 'viewer')),
    ADD COLUMN disabled_at timestamptz,
    ADD COLUMN disabled_by text REFERENCES requests.admin_users(username),
    ADD COLUMN version bigint NOT NULL DEFAULT 1;

-- The runtime can only write accounts through this operation. Check the
-- session again after locking the target against login and CLI resets.
-- +goose StatementBegin
CREATE FUNCTION requests.change_account(
    digest bytea, operation text, target text, new_role text, new_hash text,
    expected_version bigint, previous_hash text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    actor text;
    actor_role text;
    account requests.admin_users%ROWTYPE;
    result text := 'saved';
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('admin:' || target, 0));
    SELECT u.username, u.role INTO actor, actor_role
      FROM requests.admin_sessions s JOIN requests.admin_users u USING (username)
      WHERE s.token_hash = digest AND s.expires_at > clock_timestamp() AND u.active;
    IF NOT FOUND THEN RETURN 'expired'; END IF;
    SELECT * INTO account FROM requests.admin_users WHERE username = target FOR UPDATE;
    IF operation = 'password' THEN
        IF target IS DISTINCT FROM actor OR previous_hash IS DISTINCT FROM account.password_hash
            OR new_hash IS NULL THEN RETURN 'forbidden'; END IF;
        UPDATE requests.admin_users SET password_hash = new_hash, version = version + 1 WHERE username = target;
    ELSE
        IF actor_role <> 'admin' OR account.role = 'admin' THEN RETURN 'forbidden'; END IF;
        IF operation = 'create' THEN
            IF account.active THEN RETURN 'exists'; END IF;
            IF new_role NOT IN ('operator','viewer') OR new_role IS NULL OR new_hash IS NULL THEN RETURN 'forbidden'; END IF;
            IF account.username IS NULL THEN
                INSERT INTO requests.admin_users(username,role,password_hash) VALUES(target,new_role,new_hash);
            ELSE
                UPDATE requests.admin_users SET active = true, role = new_role, password_hash = new_hash,
                    version = version + 1 WHERE username = target;
                result := 'restored';
            END IF;
        ELSIF account.active IS DISTINCT FROM true OR expected_version IS DISTINCT FROM account.version THEN
            RETURN 'stale';
        ELSIF operation = 'edit' AND new_role IN ('operator','viewer') THEN
            UPDATE requests.admin_users SET role = new_role, password_hash = coalesce(new_hash,password_hash),
                version = version + 1 WHERE username = target;
        ELSIF operation = 'disable' THEN
            UPDATE requests.admin_users SET active = false, disabled_at = clock_timestamp(), disabled_by = actor,
                version = version + 1 WHERE username = target;
        ELSE
            RETURN 'forbidden';
        END IF;
    END IF;
    DELETE FROM requests.admin_sessions WHERE username = target;
    RETURN result;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION requests.change_account FROM PUBLIC;
-- +goose StatementBegin
DO $$ BEGIN
    EXECUTE format('GRANT EXECUTE ON FUNCTION requests.change_account TO %I', current_database() || '_requests');
END $$;
-- +goose StatementEnd
