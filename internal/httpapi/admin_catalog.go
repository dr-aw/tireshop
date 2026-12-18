package httpapi

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/catalogdata"
	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
	"tireshop/internal/photoupload"
	"tireshop/internal/requests"
	"tireshop/internal/requests/postgres"
	"tireshop/internal/storefront"
)

type adminPhoto struct {
	ID  string `json:"id"`
	URL string `json:"url"`
}
type adminProduct struct {
	Photos          []adminPhoto         `json:"photos,omitempty"`
	RemovedPhotoIDs []string             `json:"removed_photo_ids,omitempty"`
	PhotoOrder      []string             `json:"photo_order,omitempty"`
	ID              string               `json:"id"`
	Name            string               `json:"name"`
	UnitPriceRub    *int64               `json:"unit_price_rub"`
	Available       *bool                `json:"available"`
	Stock           *int64               `json:"stock"`
	Version         int64                `json:"version"`
	Details         *catalogdata.Details `json:"details,omitempty"`
	ImageURL        string               `json:"image_url,omitempty"`
}

// The catalog knows only the session introspection HTTP contract. The requests
// service owns users and sessions; an outage denies catalog administration.
func catalogAdmin(mux *http.ServeMux, pool *pgxpool.Pool, sessionURL string, origins []string, worker *photoupload.Worker) {
	client := &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	protect := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			timeout := 8 * time.Second
			if r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/photos") {
				timeout = 50 * time.Second
			}
			ctx, cancel := context.WithTimeout(r.Context(), timeout)
			defer cancel()
			r = r.WithContext(ctx)
			cookie, err := r.Cookie(httpcommon.SessionCookie)
			if err != nil {
				httpcommon.Fail(w, 401, "unauthorized", "Войдите в админ-панель")
				return
			}
			check, err := http.NewRequestWithContext(ctx, "GET", sessionURL, nil)
			if err != nil {
				httpcommon.Fail(w, 503, "unavailable", "Проверка сессии недоступна")
				return
			}
			check.AddCookie(cookie)
			check.Header.Set("X-Admin-Request", "1")
			resp, err := client.Do(check)
			if err != nil {
				httpcommon.Fail(w, 503, "unavailable", "Проверка сессии недоступна")
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode == 401 {
				httpcommon.Fail(w, 401, "unauthorized", "Войдите в админ-панель")
				return
			}
			if resp.StatusCode != 200 {
				httpcommon.Fail(w, 503, "unavailable", "Проверка сессии недоступна")
				return
			}
			if r.Method != "GET" && !httpcommon.AllowedMutation(w, r, origins) {
				return
			}
			var session httpcommon.Session
			raw, err := io.ReadAll(io.LimitReader(resp.Body, 4097))
			if err != nil || len(raw) > 4096 || json.Unmarshal(raw, &session) != nil || !session.Valid() {
				httpcommon.Fail(w, 503, "unavailable", "Проверка сессии недоступна")
				return
			}
			switch r.Pattern {
			case "GET /internal/exchange/snapshot":
				if session.Role == "viewer" {
					httpcommon.Forbidden(w)
					return
				}
			case "POST /api/admin/materials", "PUT /api/admin/materials/{slug}":
				if session.Role == "viewer" {
					httpcommon.Forbidden(w)
					return
				}
				r = r.WithContext(context.WithValue(ctx, materialActorKey{}, session))
			default:
				if r.Method != "GET" && r.Method != "HEAD" && session.Role != "admin" {
					httpcommon.Forbidden(w)
					return
				}
			}
			next(w, r)
		}
	}
	uploadRoutes(mux, pool, protect, worker)
	materialRoutes(mux, pool, protect)
	registerExchange(mux, pool, protect)
	mux.HandleFunc("GET /api/admin/products/order", protect(readStorefrontOrder(pool)))
	mux.HandleFunc("PUT /api/admin/products/order", protect(saveStorefrontOrder(pool)))
	mux.HandleFunc("GET /api/admin/products", protect(func(w http.ResponseWriter, r *http.Request) {

		query, err := parseCatalogQuery(r.URL.Query(), true)
		if err != nil {
			httpcommon.Fail(w, 400, "validation_error", err.Error())
			return
		}
		var total int
		if err = pool.QueryRow(r.Context(), "SELECT count(*) FROM catalog.product_details p WHERE "+query.Where, query.Args...).Scan(&total); err != nil {
			httpdberror.Write(w, err)
			return
		}
		args := append(query.Args, query.Limit, query.Offset)
		rows, err := pool.Query(r.Context(), "SELECT product_id::text,name,unit_price_rub,is_available,stock,version,pin.position,"+catalogdata.Select("p")+",(SELECT coalesce(jsonb_agg(jsonb_build_object('id',source_sha256,'url',webp_path) ORDER BY position),'[]'::jsonb) FROM catalog.product_images i WHERE i.product_id=p.product_id) FROM "+catalogOrderSource+" WHERE "+query.Where+" ORDER BY "+query.Order+fmt.Sprintf(" LIMIT $%d OFFSET $%d", len(args)-1, len(args)), args...)

		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		defer rows.Close()
		type listedProduct struct {
			adminProduct
			PinnedPosition *int `json:"pinned_position,omitempty"`
		}
		items := []listedProduct{}
		for rows.Next() {
			var p listedProduct
			var raw, photos []byte
			if err := rows.Scan(&p.ID, &p.Name, &p.UnitPriceRub, &p.Available, &p.Stock, &p.Version, &p.PinnedPosition, &raw, &photos); err != nil {
				httpdberror.Write(w, err)
				return
			}
			if err := json.Unmarshal(raw, &p.Details); err != nil {
				httpdberror.Write(w, err)
				return
			}
			if err := json.Unmarshal(photos, &p.Photos); err != nil {
				httpdberror.Write(w, err)
				return
			}
			if len(p.Photos) > 0 {
				p.ImageURL = p.Photos[0].URL
			}
			items = append(items, p)
		}
		if rows.Err() != nil {
			httpdberror.Write(w, rows.Err())
			return
		}
		httpcommon.WriteJSON(w, 200, map[string]any{"items": items, "total": total})
	}))
	mux.HandleFunc("GET /api/admin/products/filters", protect(catalogFacets(pool, true)))
	save := protect(func(w http.ResponseWriter, r *http.Request) {
		var p adminProduct
		if !httpcommon.AdminBody(w, r, &p) {
			return
		}
		if len(p.RemovedPhotoIDs) > 0 && (r.Method != http.MethodPut || p.PhotoOrder == nil) {
			httpcommon.Fail(w, 422, "validation_error", "Укажите порядок оставшихся фотографий")
			return
		}
		p.Name = strings.TrimSpace(p.Name)
		if p.Details != nil && p.Details.Validate() != nil {
			httpcommon.Fail(w, 422, "validation_error", "Проверьте характеристики товара")
			return
		}
		if utf8.RuneCountInString(p.Name) < 1 || utf8.RuneCountInString(p.Name) > 300 || p.UnitPriceRub == nil || *p.UnitPriceRub < 0 || *p.UnitPriceRub > requests.MaxAmount || p.Stock == nil || *p.Stock < 0 || *p.Stock > requests.MaxAmount || p.Available == nil {
			httpcommon.Fail(w, 422, "validation_error", "Укажите название, цену, целый остаток и доступность")
			return
		}
		tx, err := pool.Begin(r.Context())
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		defer tx.Rollback(r.Context())
		finish := func(id string) bool {
			if p.PhotoOrder != nil {
				err := saveGallery(r.Context(), tx, id, p.PhotoOrder, p.RemovedPhotoIDs)
				if errors.Is(err, errGalleryComposition) {
					httpcommon.Fail(w, 422, "validation_error", "Состав фотографий изменился")
					return false
				}
				if err != nil {
					httpdberror.Write(w, err)
					return false
				}
			}
			if p.Details != nil {
				if e := catalogdata.Save(r.Context(), tx, id, *p.Details); e != nil {
					httpdberror.Write(w, e)
					return false
				}
			}
			if e := tx.QueryRow(r.Context(), "SELECT version FROM catalog.products WHERE product_id=$1", id).Scan(&p.Version); e != nil {
				httpdberror.Write(w, e)
				return false
			}
			if e := tx.Commit(r.Context()); e != nil {
				httpdberror.Write(w, e)
				return false
			}
			if worker != nil && len(p.RemovedPhotoIDs) > 0 {
				worker.Wake()
			}
			storefront.RequestPublication(r.Context())
			return true
		}
		const quantityRequired = "Чтобы опубликовать товар, укажите количество больше нуля"
		if r.Method == "POST" {
			if *p.Available && *p.Stock == 0 {
				httpcommon.Fail(w, 422, "validation_error", quantityRequired)
				return
			}
			// The client supplies a UUID, so a retry cannot create another product.
			if !httpcommon.ValidUUID(p.ID) {
				httpcommon.Fail(w, 422, "validation_error", "Нужен идентификатор товара")
				return
			}
			tag, err := tx.Exec(r.Context(), `INSERT INTO catalog.products(product_id,name,unit_price_rub,is_available,stock) VALUES($1::uuid,$2,$3,$4,$5) ON CONFLICT(product_id) DO NOTHING`, p.ID, p.Name, *p.UnitPriceRub, *p.Available, *p.Stock)
			if err != nil {
				httpdberror.Write(w, err)
				return
			}
			if tag.RowsAffected() != 1 {
				httpdberror.Write(w, postgres.ErrVersion)
				return
			}
			p.Version = 1
			if !finish(p.ID) {
				return
			}
			httpcommon.WriteJSON(w, 201, p)
			return
		}
		id := r.PathValue("id")
		if !httpcommon.ValidUUID(id) || p.Version < 1 {
			httpcommon.Fail(w, 422, "validation_error", "Проверьте идентификатор и версию")
			return
		}
		if *p.Available && *p.Stock == 0 {
			var shown bool
			err := tx.QueryRow(r.Context(), "SELECT is_available FROM catalog.products WHERE product_id=$1::uuid AND version=$2 FOR UPDATE", id, p.Version).Scan(&shown)
			if errors.Is(err, pgx.ErrNoRows) {
				httpdberror.Write(w, postgres.ErrVersion)
				return
			}
			if err != nil {
				httpdberror.Write(w, err)
				return
			}
			if !shown {
				httpcommon.Fail(w, 422, "validation_error", quantityRequired)
				return
			}
		}
		var units any
		if p.Details != nil {
			units = p.Details.UnitsPerSale
		}
		tag, err := tx.Exec(r.Context(), `UPDATE catalog.products SET name=$2,unit_price_rub=$3,is_available=$4,stock=$5,version=version+1 WHERE product_id=$1::uuid AND version=$6 AND ($7::integer IS NULL OR units_per_sale=$7)`, id, p.Name, *p.UnitPriceRub, *p.Available, *p.Stock, p.Version, units)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		if tag.RowsAffected() != 1 {
			httpdberror.Write(w, postgres.ErrVersion)
			return
		}
		p.ID = id
		p.Version++
		if !finish(id) {
			return
		}
		httpcommon.WriteJSON(w, 200, p)
	})
	mux.HandleFunc("POST /api/admin/products", save)
	mux.HandleFunc("PUT /api/admin/products/{id}", save)
}
func catalogAdminDefaults(mux *http.ServeMux, pool *pgxpool.Pool, worker *photoupload.Worker) {
	url := os.Getenv("ADMIN_SESSION_URL")
	if url == "" {
		url = "http://127.0.0.1:8082/api/admin/session"
	}
	origins := os.Getenv("APP_ORIGINS")
	if origins == "" {
		origins = "http://localhost:5173,http://127.0.0.1:5173"
	}
	catalogAdmin(mux, pool, url, strings.Split(origins, ","), worker)
}
