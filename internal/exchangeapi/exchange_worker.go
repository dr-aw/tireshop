package exchangeapi

import (
	"context"
	"encoding/json/v2"

	"tireshop/internal/exchangecontract"
	"tireshop/internal/exchangexlsx"
)

// A previous attempt cannot overwrite the result after its lease expires.
func (s *exchangeServer) processImport(ctx context.Context, id, actor string) error {
	if err := s.acquire(ctx); err != nil {
		return err
	}
	defer func() { <-s.busy }()
	var attempt int64
	var book, snapshot []byte
	err := s.pool.QueryRow(ctx, `UPDATE exchange.imports
 SET state='working',lease_until=now()+interval '2 minutes',attempt=attempt+1
 WHERE id=$1 AND actor=$2 AND (state='queued' OR (state='working' AND lease_until<now()))
 RETURNING attempt,workbook,snapshot`, id, actor).Scan(&attempt, &book, &snapshot)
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
