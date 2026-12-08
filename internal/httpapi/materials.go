package httpapi

import (
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"tireshop/internal/catalogdata"
)

type material struct {
	Slug        string     `json:"slug"`
	Title       string     `json:"title"`
	Summary     string     `json:"summary"`
	Body        string     `json:"body"`
	Version     int64      `json:"version"`
	Published   bool       `json:"published"`
	Pending     bool       `json:"pending"`
	PublishedAt *time.Time `json:"published_at,omitempty"`
}

var materialSlug = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func materialRoutes(mux *http.ServeMux, pool *pgxpool.Pool, protect func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/admin/materials", protect(func(w http.ResponseWriter, r *http.Request) {
		rows, err := pool.Query(r.Context(), `SELECT slug,title,summary,body,version,published IS NOT NULL,
            published IS NOT NULL AND (published->>'title',published->>'body',published->>'summary')
                IS DISTINCT FROM (title,body,summary), first_published
            FROM catalog.materials ORDER BY slug`)
		if err != nil {
			adminError(w, err)
			return
		}
		defer rows.Close()
		items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[material])
		if err != nil {
			adminError(w, err)
			return
		}
		writeJSON(w, 200, items)
	}))
	mux.HandleFunc("POST /api/admin/materials", protect(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			material
			Action string `json:"action"`
		}
		if !adminJSONBody(w, r, &in, 128<<10) {
			return
		}
		if !materialSlug.MatchString(in.Slug) || len(in.Slug) > 100 || strings.TrimSpace(in.Title) == "" || len(in.Title) > 500 || len(in.Summary) > 1600 || (in.Action != "draft" && in.Action != "publish" && in.Action != "withdraw") {
			fail(w, 400, "invalid", "Проверьте адрес, заголовок и действие")
			return
		}
		if err := catalogdata.ValidateHTML(in.Body); err != nil {
			fail(w, 400, "invalid", err.Error())
			return
		}
		args := []any{in.Slug, in.Title, in.Body, in.Action, in.Summary}
		publication := "jsonb_build_object('slug',$1::text,'title',$2::text,'body',$3::text,'summary',$5::text)"
		query := `INSERT INTO catalog.materials(slug,title,body,summary,published,first_published)
 VALUES ($1,$2,$3,$5,CASE WHEN $4='publish' THEN ` + publication + ` END,
 CASE WHEN $4='publish' THEN now() END) ON CONFLICT DO NOTHING`
		if in.Version != 0 {
			args = append(args, in.Version)
			query = `UPDATE catalog.materials SET title=$2,body=$3,summary=$5,version=version+1,
 published=CASE $4 WHEN 'publish' THEN ` + publication + ` WHEN 'withdraw' THEN NULL ELSE published END,
 first_published=CASE WHEN $4='publish' THEN coalesce(first_published,now()) ELSE first_published END
 WHERE slug=$1 AND version=$6`
		}
		var version int64
		err := pool.QueryRow(r.Context(), query+" RETURNING version", args...).Scan(&version)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(w, 409, "conflict", "Материал изменён или адрес занят")
			return
		}
		if err != nil {
			adminError(w, err)
			return
		}
		writeJSON(w, 200, map[string]int64{"version": version})
	}))
}
