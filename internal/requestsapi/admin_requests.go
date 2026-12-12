package requestsapi

import (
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
		result, err := store.AdminList(r.Context(), offset, statuses)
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
