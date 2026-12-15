package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"

	"github.com/jackc/pgx/v5"
)

// ImportSales records one immutable batch. Hash the ordered rows together so
// identical deals in the same report survive, but retrying the batch is safe.
func ImportSales(ctx context.Context, conn *pgx.Conn, key, comment string, items []TextItem) (bool, error) {
	if !uuidPattern.MatchString(key) || !validText(comment, 1, 2000) || len(items) == 0 {
		return false, ErrInvalidSubmission
	}
	batch := &pgx.Batch{}
	for _, item := range items {
		if !item.Valid() {
			return false, ErrInvalidSubmission
		}
		batch.Queue(insertTextSQL, item.args("Импорт", "direct", comment)...)
	}
	data, err := json.Marshal(struct {
		Comment string
		Items   []TextItem
	}{comment, items})
	if err != nil {
		return false, err
	}
	tx, err := conn.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	replay, err := claimSubmission(ctx, tx, key, sha256.Sum256(data))
	if err != nil || replay != nil {
		return false, err
	}
	results := tx.SendBatch(ctx, batch)
	for range items {
		var id string
		if err := results.QueryRow().Scan(&id); err != nil {
			results.Close()
			if errors.Is(err, pgx.ErrNoRows) {
				return false, ErrInvalidSubmission
			}
			return false, err
		}
	}
	if err := results.Close(); err != nil {
		return false, err
	}
	_, err = commitSubmission(ctx, tx, key, Result{Code: "imported"})
	return err == nil, err
}
