// Package operatordb provides connection settings for offline operator commands.
package operatordb

import (
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

func Config(production bool) (*pgx.ConnConfig, error) {
	if production {
		ca := os.Getenv("PGSSLROOTCERT")
		if !strings.HasPrefix(ca, "/") {
			return nil, fmt.Errorf("absolute PGSSLROOTCERT path required")
		}
		file := os.Getenv("MIGRATION_PASSWORD_FILE")
		info, err := os.Stat(file)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
			return nil, fmt.Errorf("MIGRATION_PASSWORD_FILE must be a private regular file (0600)")
		}
		raw, err := os.ReadFile(file)
		if err != nil {
			return nil, fmt.Errorf("cannot read migration password file")
		}
		password := strings.TrimSuffix(strings.TrimSuffix(string(raw), "\n"), "\r")
		if password == "" {
			return nil, fmt.Errorf("empty migration password file")
		}
		u := url.URL{Scheme: "postgres", Host: "pg-2f7b3aad-snorchello-5783.g.aivencloud.com:22201", Path: "/defaultdb", User: url.User("defaultdb_migration_login")}
		q := url.Values{"sslmode": {"verify-full"}, "sslrootcert": {ca}, "connect_timeout": {"10"}}
		u.RawQuery = q.Encode()
		// Ignore inherited connection routing and credentials in production.
		for _, key := range []string{"PGSERVICE", "PGSERVICEFILE", "PGHOSTADDR", "PGOPTIONS", "PGPASSWORD", "PGPASSFILE"} {
			os.Unsetenv(key)
		}
		cfg, err := pgx.ParseConfig(u.String())
		if err != nil {
			return nil, fmt.Errorf("invalid production database configuration or CA")
		}
		cfg.Password = password
		cfg.RuntimeParams["role"] = "defaultdb_migrator"
		return cfg, nil
	}
	database := os.Getenv("PGDATABASE")
	if database != "tireshop_dev" && !regexp.MustCompile(`^tireshop_test_[a-f0-9]{16}$`).MatchString(database) {
		return nil, fmt.Errorf("only local dev/test databases are permitted")
	}
	if os.Getenv("PGHOST") != "postgres" || os.Getenv("PGPORT") != "5432" {
		return nil, fmt.Errorf("only postgres:5432 is permitted")
	}
	cfg, err := pgx.ParseConfig("")
	if err != nil {
		return nil, fmt.Errorf("invalid local database configuration")
	}
	return cfg, nil
}
