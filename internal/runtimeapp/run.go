// Package runtimeapp wires configuration, restricted DB credentials and HTTP.
// It is shared wiring, not another business service or a migration runner.
package runtimeapp

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Run owns the server and pool lifetime. Runtime logins inherit only their
// business role; migrations are never executed by the serving process.
func Run(service, addr string, newHandler func(context.Context, *pgxpool.Pool) (http.Handler, func(), error)) error {
	if service != "catalog" && service != "requests" && service != "exchange" {
		return errors.New("unknown service")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	config, err := databaseConfig(service)
	if err != nil {
		return err
	}
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("could not configure database pool")
	}
	defer pool.Close()
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	var current string
	err = pool.QueryRow(checkCtx, "SELECT current_user").Scan(&current)
	cancel()
	if err != nil || current != config.ConnConfig.User {
		return errors.New("runtime database login failed; check configuration, credentials and migrations")
	}
	handler, cleanup, err := newHandler(ctx, pool)
	if err != nil {
		return err
	}
	if cleanup != nil {
		defer cleanup()
	}
	server := &http.Server{Addr: env("HTTP_ADDR", addr), Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}

	if service == "exchange" || service == "catalog" {
		server.ReadTimeout = 60 * time.Second
		server.WriteTimeout = 90 * time.Second
	}

	// buffered to avoid goroutine leak if shutdown is immediate
	finished := make(chan error, 1)

	go func() {
		finished <- server.ListenAndServe()
	}()

	log.Printf("%s listening on %s", service, server.Addr)
	select {
	case err := <-finished:
		if !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("HTTP server: %w", err)
		}
	case <-ctx.Done():
		// Stop accepting connections, let in-flight requests finish, then release
		// the pool. A fresh context allows cleanup after the signal context ends.
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			_ = server.Close()
			return errors.New("HTTP shutdown deadline exceeded")
		}
	}
	return nil
}

func Origins() []string {
	return strings.Split(env("APP_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"), ",")
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
