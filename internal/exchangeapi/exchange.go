package exchangeapi

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/exchangecontract"
	"tireshop/internal/exchangexlsx"
	"tireshop/internal/httpcommon"
)

const exchangePrefix = "/api/admin/exchange"

type exchangeServer struct {
	pool                    *pgxpool.Pool
	client                  *http.Client
	catalog, session, token string
	origins                 []string
	busy                    chan struct{}
}
type Preview struct {
	Missing   []string `json:"missingColumns,omitempty"`
	ID        string   `json:"id"`
	Kind      string   `json:"kind"`
	Rows      []Row    `json:"rows"`
	Selected  []string `json:"selected"`
	Revision  int64    `json:"revision"`
	Applied   bool     `json:"applied"`
	EmptyBook bool     `json:"emptyBook"`
}
type exchangeJob struct {
	Preview
	draft exchangeDraft
	state string
}
type exchangeFault struct {
	status  int
	message string
}

func (e exchangeFault) Error() string { return e.message }

func Exchange(pool *pgxpool.Pool, origins []string) (http.Handler, error) {
	path := os.Getenv("EXCHANGE_TOKEN_FILE")
	if path == "" {
		path = "/run/secrets/exchange_token"
	}
	raw, err := os.ReadFile(path)
	if err != nil || strings.TrimSpace(string(raw)) == "" {
		return nil, errors.New("exchange token file missing or empty")
	}
	s := &exchangeServer{pool: pool, client: &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, token: strings.TrimSpace(string(raw)), catalog: strings.TrimRight(os.Getenv("EXCHANGE_CATALOG_URL"), "/"), session: os.Getenv("ADMIN_SESSION_URL"), origins: origins, busy: make(chan struct{}, 1)}
	if s.catalog == "" {
		s.catalog = "http://127.0.0.1:8081"
	}
	if s.session == "" {
		s.session = "http://127.0.0.1:8082/api/admin/session"
	}
	mux := http.NewServeMux()
	httpcommon.Health(mux, pool, exchangePrefix+"/ready")
	httpcommon.Revision(mux, "/api/exchange/revision")
	mux.HandleFunc("POST "+exchangePrefix+"/imports", s.protect(s.upload))
	mux.HandleFunc("GET "+exchangePrefix+"/imports", s.protect(s.latest))
	mux.HandleFunc("GET "+exchangePrefix+"/imports/{id}", s.protect(s.preview))
	mux.HandleFunc("PUT "+exchangePrefix+"/imports/{id}/decisions", s.protect(s.decisions))
	mux.HandleFunc("POST "+exchangePrefix+"/imports/{id}/apply", s.protect(s.apply))
	mux.HandleFunc("POST "+exchangePrefix+"/exports", s.protect(s.snapshotExport))
	mux.HandleFunc("GET "+exchangePrefix+"/exports/{id}/{kind}", s.protect(s.download))
	return httpcommon.Secure(mux), nil
}

func (s *exchangeServer) remote(r *http.Request, method, target string, payload []byte, catalog bool) ([]byte, error) {
	req, err := http.NewRequestWithContext(r.Context(), method, target, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	cookie, err := r.Cookie(httpcommon.SessionCookie)
	if err != nil {
		return nil, exchangeFault{401, "Войдите в админ-панель"}
	}
	req.AddCookie(cookie)
	req.Header.Set("X-Admin-Request", "1")
	if catalog {
		req.Header.Set("X-Exchange-Token", s.token)
	}
	if method != "GET" {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", r.Header.Get("Origin"))
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, (128<<20)+1))
	if err != nil {
		return nil, err
	}
	if len(body) > 128<<20 {
		return nil, errors.New("upstream response exceeds limit")
	}
	if resp.StatusCode != 200 {
		var detail struct {
			Error httpcommon.Error `json:"error"`
		}
		_ = json.Unmarshal(body, &detail)
		if detail.Error.Message == "" {
			detail.Error.Message = "Сервис временно недоступен"
		}
		return nil, exchangeFault{resp.StatusCode, detail.Error.Message}
	}
	return body, nil
}

func (s *exchangeServer) protect(next func(http.ResponseWriter, *http.Request, string) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != "GET" && !httpcommon.AllowedMutation(w, r, s.origins) {
			return
		}
		body, err := s.remote(r, "GET", s.session, nil, false)
		var actor httpcommon.Session
		if err == nil {
			err = json.Unmarshal(body, &actor)
		}
		if err == nil && !actor.Valid() {
			err = errors.New("invalid session response")
		}
		if err == nil {
			export := r.Pattern == "POST "+exchangePrefix+"/exports" || r.Pattern == "GET "+exchangePrefix+"/exports/{id}/{kind}"
			if actor.Role != "admin" && !(actor.Role == "operator" && export) {
				httpcommon.Forbidden(w)
				return
			}
		}
		if err == nil && r.PathValue("id") != "" && !httpcommon.ValidUUID(r.PathValue("id")) {
			err = pgx.ErrNoRows
		}
		if err == nil {
			err = next(w, r, actor.Username)
		}
		if err == nil {
			return
		}
		var fault exchangeFault
		switch {
		case errors.As(err, &fault):
			httpcommon.Fail(w, fault.status, "exchange", fault.message)
		case errors.Is(err, pgx.ErrNoRows):
			httpcommon.Fail(w, 404, "not_found", "Задание не найдено")
		default:
			httpcommon.Fail(w, 503, "unavailable", "Обмен временно недоступен. Повторите запрос.")
		}
	}
}
func (s *exchangeServer) acquire(ctx context.Context) error {
	select {
	case s.busy <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
func (s *exchangeServer) snapshot(r *http.Request) ([]exchangecontract.Product, error) {
	body, err := s.remote(r, "GET", s.catalog+"/internal/exchange/snapshot", nil, true)
	if err != nil {
		return nil, err
	}
	var result struct {
		Products []exchangecontract.Product `json:"products"`
	}
	err = json.Unmarshal(body, &result)
	if err == nil && result.Products == nil {
		return nil, errors.New("missing catalog snapshot")
	}
	return result.Products, err
}
func (s *exchangeServer) upload(w http.ResponseWriter, r *http.Request, actor string) error {
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" && media != "application/octet-stream" {
		return exchangeFault{415, "Выберите файл XLSX"}
	}
	if err := s.acquire(r.Context()); err != nil {
		return err
	}
	defer func() { <-s.busy }()
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<20))
	if err != nil {
		return exchangeFault{413, "Размер книги превышает лимит"}
	}
	products, err := s.snapshot(r)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(products)
	if err != nil {
		return err
	}
	var id string
	err = s.pool.QueryRow(r.Context(), `INSERT INTO exchange.imports(actor,workbook,snapshot) VALUES($1,$2,$3) RETURNING id::text`, actor, data, raw).Scan(&id)
	if err != nil {
		return err
	}
	httpcommon.WriteJSON(w, 202, map[string]any{"id": id, "pending": true})
	return nil
}
func (s *exchangeServer) load(r *http.Request, actor string) (j exchangeJob, err error) {
	j.ID = r.PathValue("id")
	var raw, sel []byte
	var failure string
	err = s.pool.QueryRow(r.Context(), `SELECT state,revision,draft,selected,failure FROM exchange.imports WHERE id=$1 AND actor=$2`, j.ID, actor).Scan(&j.state, &j.Revision, &raw, &sel, &failure)
	if err != nil {
		return
	}
	if j.state == "failed" {
		return j, exchangeFault{422, failure}
	}
	if err = json.Unmarshal(raw, &j.draft); err != nil {
		return
	}
	err = json.Unmarshal(sel, &j.Selected)
	j.Missing = j.draft.Missing
	j.EmptyBook = j.draft.EmptyBook
	j.Rows, j.Kind, j.Applied = j.draft.Rows, j.draft.Kind, j.state == "applied"
	return
}
func (s *exchangeServer) latest(w http.ResponseWriter, r *http.Request, actor string) error {
	var id string
	err := s.pool.QueryRow(r.Context(), "SELECT id::text FROM exchange.imports WHERE actor=$1 AND state IN ('queued','working','preview','applying') ORDER BY created_at DESC LIMIT 1", actor).Scan(&id)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	httpcommon.WriteJSON(w, 200, map[string]string{"id": id})
	return nil
}
func (s *exchangeServer) preview(w http.ResponseWriter, r *http.Request, actor string) error {
	j, err := s.load(r, actor)
	if err != nil {
		return err
	}
	if j.state == "queued" || j.state == "working" {
		// Request-based CPU is available while the admin waits for the preview.
		err = s.processImport(r.Context(), j.ID, actor)
		if errors.Is(err, pgx.ErrNoRows) {
			httpcommon.WriteJSON(w, 202, map[string]any{"id": j.ID, "pending": true})
			return nil
		}
		if err != nil {
			return err
		}
		j, err = s.load(r, actor)
		if err != nil {
			return err
		}
	}
	httpcommon.WriteJSON(w, 200, j.Preview)
	return nil
}
func stale() error {
	return exchangeFault{409, "Состояние изменилось. Обновите сравнение."}
}
func (s *exchangeServer) decisions(w http.ResponseWriter, r *http.Request, actor string) error {
	var input struct {
		Selected []string `json:"selected"`
		Revision int64    `json:"revision"`
	}
	if !httpcommon.AdminJSONBody(w, r, &input, 1<<20) {
		return nil
	}
	j, err := s.load(r, actor)
	if err != nil {
		return err
	}
	if j.state != "preview" || j.Revision != input.Revision {
		return stale()
	}
	seen := map[string]bool{}
	for _, key := range input.Selected {
		if _, ok := j.draft.Actions[key]; !ok || seen[key] {
			return exchangeFault{422, "Недопустимая строка сравнения"}
		}
		seen[key] = true
	}
	raw, err := json.Marshal(input.Selected)
	if err != nil {
		return err
	}
	cmd, err := s.pool.Exec(r.Context(), `UPDATE exchange.imports SET selected=$4,revision=revision+1 WHERE id=$1 AND actor=$2 AND revision=$3 AND state='preview'`, j.ID, actor, j.Revision, raw)
	if err != nil {
		return err
	}
	if cmd.RowsAffected() == 0 {
		return stale()
	}
	j.Selected = input.Selected
	j.Revision++
	httpcommon.WriteJSON(w, 200, j.Preview)
	return nil
}
func (s *exchangeServer) apply(w http.ResponseWriter, r *http.Request, actor string) error {
	var input struct {
		Revision int64 `json:"revision"`
	}
	if !httpcommon.AdminBody(w, r, &input) {
		return nil
	}
	j, err := s.load(r, actor)
	if err != nil {
		return err
	}
	if j.Applied {
		httpcommon.WriteJSON(w, 200, j.Preview)
		return nil
	}
	if j.Revision != input.Revision {
		return stale()
	}
	// Freeze the exact command before crossing the service boundary. If the
	// response is lost, retries use the same id and immutable decisions.
	cmd, err := s.pool.Exec(r.Context(), `UPDATE exchange.imports SET state='applying' WHERE id=$1 AND actor=$2 AND revision=$3 AND state IN ('preview','applying')`, j.ID, actor, j.Revision)
	if err != nil {
		return err
	}
	if cmd.RowsAffected() == 0 {
		return stale()
	}
	actions := make([]exchangecontract.Action, 0, len(j.Selected))
	for _, key := range j.Selected {
		actions = append(actions, j.draft.Actions[key])
	}
	if len(actions) > 0 {
		payload, err := json.Marshal(exchangecontract.Command{ID: j.ID, Kind: j.Kind, Expected: j.draft.Expected, Actions: actions})
		if err != nil {
			return err
		}
		_, err = s.remote(r, "POST", s.catalog+"/internal/exchange/apply", payload, true)
		if err != nil {
			var fault exchangeFault
			if errors.As(err, &fault) && (fault.status == 409 || fault.status == 422) {
				if refreshErr := s.refresh(r, actor, j); refreshErr != nil {
					return refreshErr
				}
			}
			return err
		}
	}
	_, err = s.pool.Exec(r.Context(), `UPDATE exchange.imports SET state='applied' WHERE id=$1 AND actor=$2`, j.ID, actor)
	if err != nil {
		return err
	}
	j.Applied = true
	httpcommon.WriteJSON(w, 200, j.Preview)
	return nil
}
func (s *exchangeServer) refresh(r *http.Request, actor string, j exchangeJob) error {
	var data []byte
	err := s.pool.QueryRow(r.Context(), "SELECT workbook FROM exchange.imports WHERE id=$1 AND actor=$2", j.ID, actor).Scan(&data)
	if err != nil {
		return err
	}
	var missing []string
	kind, rows, err := exchangexlsx.ParseWithMissing(data, &missing)
	if err != nil {
		return err
	}
	products, err := s.snapshot(r)
	if err != nil {
		return err
	}
	comparison := compareBook(kind, rows, products)
	comparison.Missing = missing
	raw, err := json.Marshal(comparison)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(r.Context(), `UPDATE exchange.imports SET state='preview',revision=revision+1,selected='[]',draft=$4 WHERE id=$1 AND actor=$2 AND revision=$3 AND state='applying'`, j.ID, actor, j.Revision, raw)
	return err
}

func (s *exchangeServer) snapshotExport(w http.ResponseWriter, r *http.Request, actor string) error {
	requestedAt := time.Now().UTC()
	var input struct{}
	if !httpcommon.AdminBody(w, r, &input) {
		return nil
	}
	products, err := s.snapshot(r)
	if err != nil {
		return err
	}
	products = slices.DeleteFunc(products, func(p exchangecontract.Product) bool {
		return !p.Available || !exchangecontract.HasStock(p.Kind, p.Values)
	})
	raw, err := json.Marshal(products)
	if err != nil {
		return err
	}
	var id string
	err = s.pool.QueryRow(r.Context(), `INSERT INTO exchange.exports(actor,snapshot) VALUES($1,$2) RETURNING id::text`, actor, raw).Scan(&id)
	if err != nil {
		return err
	}
	base := exchangePrefix + "/exports/" + id + "/"
	counts := map[string]int{"tyre": 0, "wheel": 0}
	for _, p := range products {
		counts[p.Kind]++
	}
	httpcommon.WriteJSON(w, 201, map[string]any{"id": id, "tyre": base + "tyre.xlsx", "wheel": base + "wheel.xlsx", "counts": counts, "requestedAt": requestedAt})
	return nil
}
func (s *exchangeServer) download(w http.ResponseWriter, r *http.Request, actor string) error {
	kind := strings.TrimSuffix(r.PathValue("kind"), ".xlsx")
	if !slices.Contains([]string{"tyre", "wheel"}, kind) {
		return pgx.ErrNoRows
	}
	if err := s.acquire(r.Context()); err != nil {
		return err
	}
	defer func() { <-s.busy }()
	var raw []byte
	err := s.pool.QueryRow(r.Context(), `SELECT snapshot FROM exchange.exports WHERE id=$1 AND actor=$2`, r.PathValue("id"), actor).Scan(&raw)
	if err != nil {
		return err
	}
	var products []exchangecontract.Product
	if err = json.Unmarshal(raw, &products); err != nil {
		return err
	}
	var rows []exchangexlsx.Row
	for _, p := range products {
		if p.Kind == kind {
			rows = append(rows, exchangexlsx.Row{Values: p.Values})
		}
	}
	data, err := exchangexlsx.Export(kind, rows)
	if err != nil {
		return err
	}
	name := "Каталог шин.xlsx"
	if kind == "wheel" {
		name = "Каталог Диски.xlsx"
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%s.xlsx; filename*=UTF-8''%s", kind, url.PathEscape(name)))
	_, err = w.Write(data)
	return err
}
