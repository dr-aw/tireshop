package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
)

func catalogSnapshot(pool *pgxpool.Pool) http.HandlerFunc {
	gate := make(chan struct{}, 1)
	return func(w http.ResponseWriter, r *http.Request) {
		select {
		case gate <- struct{}{}:
			defer func() { <-gate }()
		default:
			httpcommon.Fail(w, 429, "busy", "Повторите экспорт позже")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		tx, err := pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		defer tx.Rollback(ctx)
		rows, err := tx.Query(ctx, "SELECT "+productColumns+" FROM catalog.product_details p WHERE p.is_available ORDER BY "+publicCatalogOrder+" LIMIT 10001")
		if err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Экспорт временно недоступен")
			return
		}
		defer rows.Close()
		items := make([]productDTO, 0)
		for rows.Next() {
			p, err := readProduct(rows)
			if err != nil {
				httpcommon.Fail(w, 503, "unavailable", "Экспорт временно недоступен")
				return
			}
			p.Details.Location = ""
			p.Details.ReviewNotes = ""
			items = append(items, p)
		}
		if rows.Err() != nil || len(items) > 10000 {
			httpcommon.Fail(w, 503, "unavailable", "Экспорт неполон или превышает лимит")
			return
		}
		var materials jsontext.Value
		if err := tx.QueryRow(ctx, "SELECT coalesce(jsonb_agg(published || jsonb_build_object('published_at',first_published) ORDER BY first_published DESC,slug),'[]'::jsonb) FROM catalog.materials WHERE published IS NOT NULL").Scan(&materials); err != nil {
			httpdberror.Write(w, err)
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpdberror.Write(w, err)
			return
		}
		data, err := json.Marshal([]any{items, materials})
		if err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Экспорт временно недоступен")
			return
		}
		hash := sha256.Sum256(data)
		w.Header().Set("Cache-Control", "no-store")
		httpcommon.WriteJSON(w, 200, struct {
			Materials     jsontext.Value `json:"materials"`
			SchemaVersion int            `json:"schema_version"`
			Version       string         `json:"version"`
			GeneratedAt   string         `json:"generated_at"`
			Items         []productDTO   `json:"items"`
		}{materials, 1, hex.EncodeToString(hash[:]), time.Now().UTC().Format(time.RFC3339), items})
	}
}
