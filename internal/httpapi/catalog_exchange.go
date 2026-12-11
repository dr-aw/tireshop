package httpapi

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/exchangecontract"
	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
	"tireshop/internal/storefront"
)

var errExchangeStale = errors.New("снимок каталога устарел")
var errExchangeKey = errors.New("ключ публикации уже использован")

func registerExchange(mux *http.ServeMux, pool *pgxpool.Pool, protect func(http.HandlerFunc) http.HandlerFunc) {
	authorize := func(next http.HandlerFunc) http.HandlerFunc {
		admin := protect(next)
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			secret, err := os.ReadFile(os.Getenv("EXCHANGE_TOKEN_FILE"))
			token := strings.TrimSpace(string(secret))
			if err != nil || token == "" || subtle.ConstantTimeCompare([]byte(token), []byte(r.Header.Get("X-Exchange-Token"))) != 1 {
				httpcommon.Fail(w, 403, "exchange_token", "Доступ к обмену запрещён")
				return
			}
			admin(w, r)
		}
	}
	mux.HandleFunc("GET /internal/exchange/snapshot", authorize(func(w http.ResponseWriter, r *http.Request) {
		products, err := exchangeSnapshot(r.Context(), pool, "")
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		httpcommon.WriteJSON(w, 200, map[string]any{"products": products})
	}))
	mux.HandleFunc("POST /internal/exchange/apply", authorize(func(w http.ResponseWriter, r *http.Request) {
		var command exchangecontract.Command
		if !httpcommon.AdminJSONBody(w, r, &command, 32<<20) {
			return
		}
		err := publishExchange(r.Context(), pool, command)
		var invalid exchangecontract.ValidationError
		var pg *pgconn.PgError
		switch {
		case err == nil:
			storefront.RequestPublication(r.Context())
			httpcommon.WriteJSON(w, 200, map[string]bool{"ok": true})
		case errors.Is(err, errExchangeStale), errors.Is(err, errExchangeKey):
			httpcommon.Fail(w, 409, "conflict", err.Error())
		case errors.As(err, &invalid):
			httpcommon.Fail(w, 422, "validation_error", err.Error())
		case errors.As(err, &pg):
			switch pg.Code {
			case "23505", "40001", "40P01", "55P03":
				httpcommon.Fail(w, 409, "conflict", errExchangeStale.Error())
			case "23514", "22003":
				httpcommon.Fail(w, 422, "validation_error", "Значение вне допустимого диапазона")
			default:
				httpdberror.Write(w, err)
			}
		default:
			httpdberror.Write(w, err)
		}
	}))
}

func publishExchange(ctx context.Context, pool *pgxpool.Pool, command exchangecontract.Command) error {
	if !httpcommon.ValidUUID(command.ID) || (command.Kind != "tyre" && command.Kind != "wheel") || command.Expected == nil || command.Actions == nil {
		return exchangecontract.ValidationError("Проверьте ключ публикации, категорию, версии и действия")
	}
	expected := make(map[string]int64, len(command.Expected))
	for id, version := range command.Expected {
		key := strings.ToLower(id)
		if !httpcommon.ValidUUID(id) || version < 1 || expected[key] != 0 {
			return exchangecontract.ValidationError("Проверьте идентификаторы и версии снимка")
		}
		expected[key] = version
	}
	command.Expected = expected
	command.ID = strings.ToLower(command.ID)
	raw, err := json.Marshal(command, json.Deterministic(true))
	if err != nil {
		return err
	}
	digest := sha256.Sum256(raw)
	hash := hex.EncodeToString(digest[:])
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, "SET LOCAL lock_timeout='3s'"); err != nil {
		return err
	}
	// This also excludes inserts and category moves by writers outside exchange.
	// EXCLUSIVE conflicts with dispatch's SELECT FOR UPDATE while allowing readers.
	if _, err = tx.Exec(ctx, "LOCK TABLE catalog.products IN EXCLUSIVE MODE"); err != nil {
		return err
	}
	var savedHash string
	err = tx.QueryRow(ctx, "SELECT command_hash FROM catalog.exchange_publications WHERE publication_id=$1", command.ID).Scan(&savedHash)
	if err == nil {
		if savedHash != hash {
			return errExchangeKey
		}
		return nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	current, err := exchangeSnapshot(ctx, tx, command.Kind)
	if err != nil {
		return err
	}
	if len(current) != len(command.Expected) {
		return errExchangeStale
	}
	products := make(map[string]exchangecontract.Product, len(current))
	for _, product := range current {
		if expected[product.ID] != product.Version {
			return errExchangeStale
		}
		products[product.ID] = product
	}
	seen := map[string]bool{}
	for _, action := range command.Actions {
		var previous exchangecontract.Product
		if action.Type != "add" {
			id := strings.ToLower(action.ID)
			previous = products[id]
			if previous.ID == "" || seen[id] || strings.TrimSpace(previous.Values["Артикул"]) == "" {
				return exchangecontract.ValidationError("Проверьте идентификатор и артикул товара")
			}
			seen[id] = true
		}
		switch action.Type {
		case "disable":
			if _, err = tx.Exec(ctx, "UPDATE catalog.products SET is_available=false, version=version+1 WHERE product_id=$1", previous.ID); err != nil {
				return err
			}
		case "add", "update":
			if err = saveExchangeRow(ctx, tx, command.Kind, previous, action); err != nil {
				return err
			}
		default:
			return exchangecontract.ValidationError("Неизвестное действие")
		}
	}
	if _, err = tx.Exec(ctx, "INSERT INTO catalog.exchange_publications(publication_id,command_hash) VALUES($1,$2)", command.ID, hash); err != nil {
		return fmt.Errorf("record exchange publication: %w", err)
	}
	return tx.Commit(ctx)
}
