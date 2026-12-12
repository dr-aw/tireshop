package requestsapi

import (
	"errors"
	"net/http"

	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
	"tireshop/internal/requests/postgres"
)

func (a adminGate) financeRoutes(mux *http.ServeMux) {
	store := postgres.New(a.pool)
	route := func(pattern string, fn func(http.ResponseWriter, *http.Request, httpcommon.Session)) {
		mux.HandleFunc(pattern, a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
			if actor.Role != "admin" && actor.Role != "operator" {
				httpcommon.Forbidden(w)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			fn(w, r, actor)
		}))
	}
	route("GET /api/admin/finance", func(w http.ResponseWriter, r *http.Request, _ httpcommon.Session) {
		p, ok := reportPeriod(w, r)
		if !ok {
			return
		}
		groups, err := store.Finance(r.Context(), p)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		httpcommon.WriteJSON(w, 200, groups)
	})
	route("GET /api/admin/expenses", func(w http.ResponseWriter, r *http.Request, _ httpcommon.Session) {
		p, ok := reportPeriod(w, r)
		if !ok {
			return
		}
		offset, ok := pageOffset(w, r)
		if !ok {
			return
		}
		q := r.URL.Query()
		page, err := store.Expenses(r.Context(), p, q.Get("category"), q.Get("author"), q.Get("status"), offset)
		if errors.Is(err, postgres.ErrInvalidSubmission) {
			httpcommon.Fail(w, 422, "validation_error", "Проверьте фильтры расходов")
			return
		}
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		httpcommon.WriteJSON(w, 200, page)
	})
	route("POST /api/admin/expenses", func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		var in postgres.ExpenseInput
		if !httpcommon.AdminBody(w, r, &in) {
			return
		}
		err := store.AddExpense(r.Context(), actor.Username, in)
		switch {
		case errors.Is(err, postgres.ErrInvalidSubmission):
			httpcommon.Fail(w, 422, "validation_error", "Проверьте сумму, категорию и дату расхода. Будущие даты недоступны.")
		case errors.Is(err, postgres.ErrIdempotencyConflict):
			httpcommon.Fail(w, 409, "key_conflict", "Расход с этим номером уже записан. Проверьте журнал.")
		case err != nil:
			httpdberror.Write(w, err)
		default:
			httpcommon.WriteJSON(w, 201, map[string]string{"id": in.ID})
		}
	})
	route("POST /api/admin/expenses/{id}/cancel", func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		var in struct {
			Reason string `json:"reason"`
		}
		if !httpcommon.AdminBody(w, r, &in) {
			return
		}
		id := r.PathValue("id")
		err := store.CancelExpense(r.Context(), id, actor.Username, actor.Role == "admin", in.Reason)
		switch {
		case errors.Is(err, postgres.ErrForeignExpense):
			httpcommon.Forbidden(w)
		case errors.Is(err, postgres.ErrInvalidSubmission):
			httpcommon.Fail(w, 422, "validation_error", "Укажите расход и причину отмены")
		case errors.Is(err, postgres.ErrVersion):
			httpcommon.Fail(w, 409, "already_cancelled", "Расход уже отменён. Обновите журнал.")
		case err != nil:
			httpdberror.Write(w, err)
		default:
			httpcommon.WriteJSON(w, 200, map[string]string{"id": id})
		}
	})
}

func reportPeriod(w http.ResponseWriter, r *http.Request) (postgres.Period, bool) {
	q := r.URL.Query()
	p, err := postgres.ParsePeriod(q.Get("from"), q.Get("to"))
	if err != nil {
		httpcommon.Fail(w, 422, "validation_error", "Выберите период от 1 до 366 дней")
	}
	return p, err == nil
}
