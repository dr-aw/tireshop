-- Inspect effective access, including PUBLIC and column grants, without
-- reading rows or probing writes. Also runs before the provisioning commit.
SET LOCAL tireshop.backup_login = :'backup_login';
DO $audit$
DECLARE
  account name := current_setting('tireshop.backup_login');
  reader name := current_database() || '_backup';
  schemas text[] := ARRAY['catalog','requests','exchange'];
  namespace text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = account AND rolcanlogin AND rolconnlimit = 2)
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname = reader AND NOT rolcanlogin)
     OR EXISTS (SELECT FROM pg_roles WHERE rolname IN (account, reader)
                AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
     OR NOT pg_has_role(account, reader, 'USAGE')
     OR EXISTS (SELECT FROM pg_auth_members
                WHERE member IN (account::regrole, reader::regrole)
                  AND (roleid <> reader::regrole OR admin_option OR set_option))
  THEN RAISE EXCEPTION 'Unexpected backup role attributes or memberships'; END IF;

  IF account = session_user AND current_setting('default_transaction_read_only') <> 'on'
  THEN RAISE EXCEPTION 'Backup login does not default to read-only'; END IF;
  IF NOT has_database_privilege(account, current_database(), 'CONNECT')
     OR has_database_privilege(account, current_database(), 'CREATE,TEMP')
     OR EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(account, oid, 'CREATE'))
  THEN RAISE EXCEPTION 'Unexpected database or schema permissions'; END IF;

  FOREACH namespace IN ARRAY schemas LOOP
    -- The provisioning admin need not inherit USAGE on application schemas.
    IF NOT has_schema_privilege(account, namespace, 'USAGE')
       OR NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = namespace AND c.relname = 'goose_db_version' AND c.relkind = 'r')
    THEN RAISE EXCEPTION 'Missing access to schema %', namespace; END IF;
    IF (SELECT count(DISTINCT d.defaclobjtype)
        FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
        CROSS JOIN LATERAL aclexplode(d.defaclacl) g
        WHERE n.nspname = namespace AND d.defaclrole = (current_database() || '_migrator')::regrole
          AND d.defaclobjtype IN ('r','S') AND g.grantee = reader::regrole
          AND g.privilege_type = 'SELECT') <> 2
    THEN RAISE EXCEPTION 'Missing future table or sequence access in %', namespace; END IF;
  END LOOP;
  IF EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ANY(schemas) AND c.relkind IN ('r','p','v','m','f')
      AND (c.relrowsecurity OR NOT has_table_privilege(account, c.oid, 'SELECT')
           OR has_table_privilege(account, c.oid, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
           OR has_any_column_privilege(account, c.oid, 'INSERT,UPDATE,REFERENCES'))
  ) THEN RAISE EXCEPTION 'Unexpected table access or row-level security'; END IF;
  IF EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ANY(schemas) AND c.relkind = 'S'
      AND (NOT has_sequence_privilege(account, c.oid, 'SELECT')
           OR has_sequence_privilege(account, c.oid, 'USAGE,UPDATE'))
  ) THEN RAISE EXCEPTION 'Unexpected sequence permissions'; END IF;
  IF EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = ANY(schemas) AND p.prosecdef
      AND has_function_privilege(account, p.oid, 'EXECUTE')
  ) THEN RAISE EXCEPTION 'Backup can execute a privileged application function'; END IF;
END
$audit$;
