package requestsapi

import (
	"errors"
	"net/http"
	"strconv"

	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
	"tireshop/internal/requests"
	"tireshop/internal/requests/postgres"
)

func pageOffset(w http.ResponseWriter, r *http.Request) (int, bool) {
	raw := r.URL.Query().Get("offset")
	if raw == "" {
		return 0, true
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 0 || n > 100000 {
		httpcommon.Fail(w, 400, "validation_error", "Некорректная страница")
		return 0, false
	}
	return n, true
}
func (a adminGate) requestRoutes(mux *http.ServeMux) {
	store := postgres.New(a.pool)
	mux.HandleFunc("POST /api/admin/requests", a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		if actor.Role != "admin" && actor.Role != "operator" {
			httpcommon.Forbidden(w)
			return
		}
		var in postgres.Sale
		if !httpcommon.AdminBody(w, r, &in) {
			return
		}
		result, err := store.Sell(r.Context(), actor.Username, in)
		switch {
		case errors.Is(err, postgres.ErrStock):
			httpcommon.Fail(w, 409, "insufficient_stock", "Продажа не проведена. Проверьте доступность и остатки товаров.")
		case errors.Is(err, postgres.ErrIdempotencyConflict):
			httpcommon.Fail(w, 409, "key_conflict", "Продажа с этим ключом уже проведена. Проверьте журнал.")
		case errors.Is(err, postgres.ErrInvalidSubmission):
			httpcommon.Fail(w, 422, "validation_error", "Проверьте канал, состав, цены и количество товаров.")
		case err != nil:
			httpdberror.Write(w, err)
		default:
			httpcommon.WriteJSON(w, 201, result)
		}
	}))
	mux.HandleFunc("GET /api/admin/requests", a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		offset, ok := pageOffset(w, r)
		if !ok {
			return
		}
		statuses := r.URL.Query()["status"]
		for _, status := range statuses {
			if !requests.Status(status).Valid() {
				httpcommon.Fail(w, 400, "validation_error", "Некорректный статус заявки")
				return
			}
		}
		channel := r.URL.Query().Get("channel")
		if channel != "" && channel != "site" && !postgres.ManualChannel(channel) {
			httpcommon.Fail(w, 400, "validation_error", "Некорректный канал продажи")
			return
		}
		var period *postgres.Period
		if r.URL.Query().Has("from") || r.URL.Query().Has("to") {
			p, ok := reportPeriod(w, r)
			if !ok {
				return
			}
			period = &p
		}
		result, err := store.AdminList(r.Context(), offset, statuses, channel, period)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		httpcommon.WriteJSON(w, 200, result)
	}))
	mux.HandleFunc("GET /api/admin/requests/{id}", a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		id := r.PathValue("id")
		if !httpcommon.ValidUUID(id) {
			httpcommon.Fail(w, 400, "validation_error", "Некорректный номер заявки")
			return
		}
		v, err := store.AdminGet(r.Context(), id)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		httpcommon.WriteJSON(w, 200, v)
	}))
	mux.HandleFunc("PUT /api/admin/requests/{id}", a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		if actor.Role == "viewer" {
			httpcommon.Forbidden(w)
			return
		}
		id := r.PathValue("id")
		if !httpcommon.ValidUUID(id) {
			httpcommon.Fail(w, 400, "validation_error", "Некорректный номер заявки")
			return
		}
		var in postgres.AdminEdit
		if !httpcommon.AdminBody(w, r, &in) {
			return
		}
		v, err := store.AdminEdit(r.Context(), id, actor.Username, in)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		httpcommon.WriteJSON(w, 200, v)
	}))
}
