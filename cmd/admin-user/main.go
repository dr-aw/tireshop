// admin-user is an operator provisioning tool, never an HTTP registration endpoint.
package main

import (
	"context"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"tireshop/internal/adminauth"
	"tireshop/internal/operatordb"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run() error {
	args := os.Args[1:]
	production := len(args) > 0 && args[0] == "--production"
	if production {
		args = args[1:]
	}
	if len(args) != 2 || !regexp.MustCompile(`^[a-z0-9_.-]{1,80}$`).MatchString(args[0]) {
		return fmt.Errorf("usage: admin-user [--production] USERNAME PASSWORD_FILE (15 characters, up to 1024 bytes, file mode 0600)")
	}
	info, err := os.Stat(args[1])
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return fmt.Errorf("password file must be a private regular file (0600)")
	}
	raw, err := os.ReadFile(args[1])
	if err != nil {
		return fmt.Errorf("cannot read password file")
	}
	password := strings.TrimSuffix(strings.TrimSuffix(string(raw), "\n"), "\r")
	if !adminauth.ValidPassword(password) {
		return fmt.Errorf("password must contain at least 15 characters, up to 1024 bytes")
	}
	config, err := operatordb.Config(production)
	if err != nil {
		return err
	}
	hash := adminauth.Hash(password)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, err := pgx.ConnectConfig(ctx, config)
	if err != nil {
		return fmt.Errorf("database connection failed")
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		return fmt.Errorf("transaction failed")
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "admin:"+args[0]); err != nil {
		return fmt.Errorf("account lock failed")
	}
	_, err = tx.Exec(ctx, `INSERT INTO requests.admin_users(username,password_hash) VALUES($1,$2)
 ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,active=true,version=requests.admin_users.version+1`, args[0], hash)
	if err != nil {
		return fmt.Errorf("account update failed; apply migrations first")
	}
	_, err = tx.Exec(ctx, `DELETE FROM requests.admin_sessions WHERE username=$1`, args[0])
	if err != nil {
		return fmt.Errorf("session revocation failed")
	}
	if tx.Commit(ctx) != nil {
		return fmt.Errorf("commit could not be confirmed")
	}
	fmt.Println("Account saved; previous sessions revoked.")
	return nil
}
