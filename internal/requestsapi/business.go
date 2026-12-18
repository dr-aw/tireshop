package requestsapi

import (
	"errors"
	"net/http"

	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
	"tireshop/internal/requests/postgres"
)

func businessResult(w http.ResponseWriter, status int, result any, err error) {
	switch {
	case errors.Is(err, postgres.ErrSaleDebtExists):
		httpcommon.Fail(w, 409, "sale_debt_exists", "Долг по этой продаже уже записан. Откройте его для изменения.")
	case errors.Is(err, postgres.ErrInvalidSubmission):
		httpcommon.Fail(w, 422, "validation_error", "Проверьте обязательные поля, даты и допустимые значения.")
	case errors.Is(err, postgres.ErrIdempotencyConflict):
		httpcommon.Fail(w, 409, "key_conflict", "Запись уже существует. Обновите список перед повтором.")
	case err != nil:
		httpdberror.Write(w, err)
	default:
		httpcommon.WriteJSON(w, status, result)
	}
}

// Keep contact searches out of URLs and access logs.
func businessSearch(w http.ResponseWriter, r *http.Request) (string, int, bool) {
	var body struct {
		Query string `json:"query"`
	}
	if r.Method == "POST" && !httpcommon.AdminBody(w, r, &body) {
		return "", 0, false
	}
	offset, ok := pageOffset(w, r)
	return body.Query, offset, ok
}

func (a adminGate) businessRoutes(mux *http.ServeMux) {
	store := postgres.New(a.pool)
	route := a.operatorRoutes(mux)
	route("GET /api/admin/calendar", func(w http.ResponseWriter, r *http.Request, _ httpcommon.Session) {
		period, ok := reportPeriod(w, r)
		if !ok {
			return
		}
		days, err := store.Calendar(r.Context(), period)
		businessResult(w, 200, days, err)
	})
	tasks := func(w http.ResponseWriter, r *http.Request, _ httpcommon.Session) {
		query, offset, ok := businessSearch(w, r)
		if !ok {
			return
		}
		q := r.URL.Query()
		page, err := store.Tasks(r.Context(), postgres.TaskFilter{Query: query, Offset: offset, Status: q.Get("status"), Day: q.Get("day")})
		businessResult(w, 200, page, err)
	}
	route("GET /api/admin/tasks", tasks)
	route("POST /api/admin/tasks/search", tasks)
	debts := func(w http.ResponseWriter, r *http.Request, _ httpcommon.Session) {
		query, offset, ok := businessSearch(w, r)
		if !ok {
			return
		}
		q := r.URL.Query()
		page, err := store.Debts(r.Context(), postgres.DebtFilter{Query: query, Offset: offset, Status: q.Get("status"), OpenedOn: q.Get("opened_on"), DueOn: q.Get("due_on"), RequestID: q.Get("request_id")})
		businessResult(w, 200, page, err)
	}
	route("GET /api/admin/debts", debts)
	route("POST /api/admin/debts/search", debts)
	route("GET /api/admin/tasks/{id}", func(w http.ResponseWriter, r *http.Request, _ httpcommon.Session) {
		task, err := store.Task(r.Context(), r.PathValue("id"))
		businessResult(w, 200, task, err)
	})
	route("GET /api/admin/debts/{id}", func(w http.ResponseWriter, r *http.Request, _ httpcommon.Session) {
		debt, err := store.Debt(r.Context(), r.PathValue("id"))
		businessResult(w, 200, debt, err)
	})
	saveTask := func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		var in postgres.TaskInput
		if !httpcommon.AdminBody(w, r, &in) {
			return
		}
		create := r.Method == http.MethodPost
		status := http.StatusCreated
		if !create {
			status = 200
			in.ID = r.PathValue("id")
		}
		saved, err := store.SaveTask(r.Context(), actor.Username, in, create)
		businessResult(w, status, saved, err)
	}
	route("POST /api/admin/tasks", saveTask)
	route("PUT /api/admin/tasks/{id}", saveTask)
	saveDebt := func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		// Omitting the balance must never silently mark a debt paid.
		var in struct {
			postgres.DebtInput
			Balance *int64 `json:"balance_rub"`
		}
		if !httpcommon.AdminBody(w, r, &in) {
			return
		}
		if in.Balance == nil {
			httpcommon.Fail(w, 422, "validation_error", "Укажите остаток долга в рублях")
			return
		}
		in.BalanceRub = *in.Balance
		create := r.Method == http.MethodPost
		status := http.StatusCreated
		if !create {
			status = 200
			in.ID = r.PathValue("id")
		}
		saved, err := store.SaveDebt(r.Context(), actor.Username, in.DebtInput, create)
		businessResult(w, status, saved, err)
	}
	route("POST /api/admin/debts", saveDebt)
	route("PUT /api/admin/debts/{id}", saveDebt)
}
