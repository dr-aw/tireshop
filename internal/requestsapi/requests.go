package requestsapi

import (
	"context"
	"encoding/json/v2"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/httpcommon"
	"tireshop/internal/requests"
	"tireshop/internal/requests/postgres"
)

type itemInput struct {
	ProductID            string `json:"product_id"`
	Quantity             *int64 `json:"quantity"`
	ExpectedUnitPriceRub *int64 `json:"expected_unit_price_rub"`
}
type submissionInput struct {
	CustomerName string      `json:"customer_name"`
	Phone        string      `json:"phone"`
	Comment      string      `json:"comment"`
	Items        []itemInput `json:"items"`
}

// Requests keeps public submissions separate from session-protected admin APIs.
func Requests(pool *pgxpool.Pool, allowedOrigins []string) http.Handler {
	mux := http.NewServeMux()
	httpcommon.Health(mux, pool, "/api/admin/requests/ready")
	httpcommon.Revision(mux, "/api/requests/revision")
	admin := adminGate{pool: pool, origins: allowedOrigins}
	admin.routes(mux)
	admin.requestRoutes(mux)
	admin.financeRoutes(mux)
	admin.businessRoutes(mux)
	store := postgres.New(pool)
	mux.HandleFunc("POST /internal/notifications/release", releaseHandler(store))
	admin.inboxRoutes(mux)
	limits := &limiter{clients: make(map[string]bucket)}
	inflight := make(chan struct{}, 8)
	mux.HandleFunc("POST /api/requests", func(w http.ResponseWriter, r *http.Request) {
		// Browsers must use our same-origin frontend. Non-browser API clients may
		// omit Origin; JSON and the idempotency key are still required.
		if origin := r.Header.Get("Origin"); origin != "" {
			allowed := false
			for _, candidate := range allowedOrigins {
				allowed = allowed || origin == candidate
			}
			if !allowed {
				httpcommon.Fail(w, 403, "origin_denied", "Источник запроса не разрешён")
				return
			}
		}
		mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || mediaType != "application/json" {
			httpcommon.Fail(w, 415, "unsupported_media_type", "Ожидается JSON")
			return
		}
		if !limits.allow(r.RemoteAddr) {
			w.Header().Set("Retry-After", "1")
			httpcommon.Fail(w, 429, "rate_limited", "Слишком много запросов. Повторите чуть позже")
			return
		}
		select {
		case inflight <- struct{}{}:
			defer func() { <-inflight }()
		default:
			w.Header().Set("Retry-After", "1")
			httpcommon.Fail(w, 503, "unavailable", "Сервис занят. Повторите отправку чуть позже")
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				httpcommon.Fail(w, 413, "body_too_large", "Заявка слишком большая")
			} else {
				httpcommon.Fail(w, 400, "invalid_json", "Не удалось прочитать заявку")
			}
			return
		}
		var input submissionInput
		// v2 rejects duplicate JSON members; unknown fields are also rejected so
		// misspelled prices cannot silently become zero. Pointers detect omissions.
		if json.Unmarshal(body, &input, json.RejectUnknownMembers(true)) != nil {
			httpcommon.Fail(w, 400, "invalid_json", "Проверьте формат заявки")
			return
		}
		submission := postgres.Submission{CustomerName: input.CustomerName, Phone: input.Phone, Comment: input.Comment}
		for _, item := range input.Items {
			if item.Quantity == nil || item.ExpectedUnitPriceRub == nil {
				httpcommon.Fail(w, 422, "validation_error", "Укажите количество и цену товара")
				return
			}
			submission.Items = append(submission.Items, requests.RequestedItem{ProductID: item.ProductID, Quantity: *item.Quantity, ExpectedUnitPriceRub: *item.ExpectedUnitPriceRub})
		}
		// Start the DB budget before pool acquisition. Queueing, SQL and COMMIT
		// share this deadline; a timeout never proves that a commit did not happen.
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		result, err := store.Create(ctx, r.Header.Get("Idempotency-Key"), submission)
		switch {
		case errors.Is(err, postgres.ErrInvalidSubmission):
			httpcommon.Fail(w, 422, "validation_error", "Проверьте контакты, количество и ключ отправки")
			return
		case errors.Is(err, postgres.ErrIdempotencyConflict):
			httpcommon.Fail(w, 409, "idempotency_conflict", "Эта попытка уже использована для других данных")
			return
		case err != nil:
			// Do not expose SQL errors or log contact data. The frontend retains
			// the exact attempt and retries with its existing key after recovery.
			w.Header().Set("Retry-After", "1")
			httpcommon.Fail(w, 503, "unavailable", "Не удалось подтвердить приём. Повторите ту же отправку")
			return
		}
		switch result.Code {
		case "created":
			httpcommon.WriteJSON(w, 201, map[string]string{"request_id": result.RequestID, "message": "Заявка получена"})
		case "price_changed":
			type priceItem struct {
				UnitLabel    string `json:"unit_label"`
				ProductID    string `json:"product_id"`
				Name         string `json:"name"`
				Quantity     int64  `json:"quantity"`
				UnitPriceRub int64  `json:"unit_price_rub"`
			}
			items := make([]priceItem, 0, len(result.Quote.Items))
			for _, item := range result.Quote.Items {
				items = append(items, priceItem{item.UnitLabel, item.ProductID, item.Name, item.Quantity, item.UnitPriceRub})
			}
			httpcommon.WriteJSON(w, 409, struct {
				Error    httpcommon.Error `json:"error"`
				Items    []priceItem      `json:"items"`
				TotalRub int64            `json:"total_rub"`
			}{httpcommon.Error{Code: "price_changed", Message: "Цена изменилась. Подтвердите новую сумму"}, items, result.Quote.TotalRub})
		case "product_unavailable":
			httpcommon.Fail(w, 409, "product_unavailable", "Один из товаров больше недоступен. Измените состав заявки")
		case "invalid_items":
			httpcommon.Fail(w, 422, "validation_error", "Проверьте товары и сумму заявки")
		default:
			httpcommon.Fail(w, 503, "unavailable", "Не удалось подтвердить приём заявки")
		}
	})
	return httpcommon.Secure(mux)
}

type bucket struct {
	tokens float64
	last   time.Time
}
type limiter struct {
	mu      sync.Mutex
	clients map[string]bucket
}

// Allow uses only the socket peer, never an untrusted X-Forwarded-For header.
// This bounded, process-local limiter is suitable for the local first slice.
// A deployed proxy must have an explicit trusted-proxy policy before per-client
// limits can distinguish visitors behind it.
func (l *limiter) allow(remote string) bool {
	ip, _, err := net.SplitHostPort(remote)
	if err != nil {
		ip = remote
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	b, exists := l.clients[ip]
	if !exists {
		if len(l.clients) >= 1024 {
			for key, old := range l.clients {
				if now.Sub(old.last) > 5*time.Minute {
					delete(l.clients, key)
				}
			}
			if len(l.clients) >= 1024 {
				return false
			}
		}
		b = bucket{tokens: 30, last: now}
	}
	b.tokens = min(30, b.tokens+now.Sub(b.last).Seconds())
	b.last = now
	allowed := b.tokens >= 1
	if allowed {
		b.tokens--
	}
	l.clients[ip] = b
	return allowed
}
