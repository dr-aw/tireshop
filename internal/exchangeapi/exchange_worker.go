package exchangeapi

import (
	"context"
	"encoding/json/v2"
	"errors"
	"log"
	"time"

	"github.com/jackc/pgx/v5"

	"tireshop/internal/exchangecontract"
	"tireshop/internal/exchangexlsx"
)

// Leases survive process exits. An expired attempt cannot overwrite the
// result of another worker that acquired the same job.
func (s *exchangeServer) worker(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		err := s.processNext(ctx)
		if err == nil {
			continue
		}
		if !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
			log.Print("exchange queue unavailable; will retry")
		}
		select {
		case <-ctx.Done():
			return
		case <-s.wake:
		case <-ticker.C:
		}
	}
}
func (s *exchangeServer) processNext(ctx context.Context) error {
	var id string
	var attempt int64
	var book, snapshot []byte
	err := s.pool.QueryRow(ctx, `WITH next AS (
 SELECT id FROM exchange.imports WHERE state='queued' OR (state='working' AND lease_until<now())
 ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE exchange.imports i SET state='working',lease_until=now()+interval '2 minutes',attempt=attempt+1
 FROM next WHERE i.id=next.id RETURNING i.id::text,i.attempt,i.workbook,i.snapshot`).Scan(&id, &attempt, &book, &snapshot)
	if err != nil {
		return err
	}
	var missing []string
	kind, rows, parseErr := exchangexlsx.ParseWithMissing(book, &missing)
	if parseErr != nil {
		_, err = s.pool.Exec(ctx, `UPDATE exchange.imports SET state='failed',failure=$3,snapshot=NULL,lease_until=NULL WHERE id=$1 AND attempt=$2`, id, attempt, parseErr.Error())
		return err
	}
	var products []exchangecontract.Product
	if err = json.Unmarshal(snapshot, &products); err != nil {
		return err
	}
	comparison := compareBook(kind, rows, products)
	comparison.Missing = missing
	draft, err := json.Marshal(comparison)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `UPDATE exchange.imports SET state='preview',draft=$3,snapshot=NULL,lease_until=NULL WHERE id=$1 AND attempt=$2 AND state='working'`, id, attempt, draft)
	return err
}
