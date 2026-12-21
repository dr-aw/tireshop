package httpapi

import (
	"context"
	"encoding/json/v2"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/catalogdata"
	"tireshop/internal/httpcommon"
	"tireshop/internal/photoupload"
)

type productDTO struct {
	ID           string              `json:"id"`
	Name         string              `json:"name"`
	UnitPriceRub int64               `json:"unit_price_rub"`
	Available    bool                `json:"available"`
	Stock        int64               `json:"stock"`
	UnitLabel    string              `json:"unit_label"`
	Details      catalogdata.Details `json:"details"`
	Images       []catalogdata.Image `json:"images"`
}

var productColumns = `p.product_id::text,p.name,p.unit_price_rub,p.is_available,p.stock,` + catalogdata.Select("p") + `,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('url',webp_path,'width',width,'height',height) ORDER BY position),'[]'::jsonb) FROM catalog.product_images i WHERE i.product_id=p.product_id)`

func readProduct(row pgx.Row) (productDTO, error) {
	var p productDTO
	var details, images []byte
	err := row.Scan(&p.ID, &p.Name, &p.UnitPriceRub, &p.Available, &p.Stock, &details, &images)
	if err != nil {
		return p, err
	}
	if err = json.Unmarshal(details, &p.Details); err != nil {
		return p, err
	}
	if err = json.Unmarshal(images, &p.Images); err != nil {
		return p, err
	}
	p.UnitLabel = p.Details.UnitLabel()
	return p, nil
}

// Catalog separates public reads from session-protected administration.
// Pagination bounds responses; unavailable products are omitted from public
// lists but can be read by ID.
func Catalog(pool *pgxpool.Pool) http.Handler {
	return CatalogWithUploads(pool, nil)
}

func CatalogWithUploads(pool *pgxpool.Pool, worker *photoupload.Worker) http.Handler {
	mux := http.NewServeMux()
	httpcommon.Health(mux, pool, "/api/admin/products/ready")
	httpcommon.Revision(mux, "/api/catalog/revision")
	catalogAdminDefaults(mux, pool, worker)
	mux.HandleFunc("GET /api/products", func(w http.ResponseWriter, r *http.Request) {
		query, err := parseCatalogQuery(r.URL.Query(), false)
		if err != nil {
			httpcommon.Fail(w, 400, "validation_error", err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		var total int
		if err = pool.QueryRow(ctx, "SELECT count(*) FROM catalog.product_details p WHERE "+query.Where, query.Args...).Scan(&total); err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Каталог временно недоступен")
			return
		}
		sql, args := publicCatalogPageQuery(query)
		rows, err := pool.Query(ctx, sql, args...)

		if err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Каталог временно недоступен")
			return
		}
		defer rows.Close()
		products := make([]productDTO, 0)
		for rows.Next() {
			p, err := readProduct(rows)
			if err != nil {
				httpcommon.Fail(w, 503, "unavailable", "Каталог временно недоступен")
				return
			}
			p.Details.Location = ""
			p.Details.ReviewNotes = ""
			products = append(products, p)
		}
		if rows.Err() != nil {
			httpcommon.Fail(w, 503, "unavailable", "Каталог временно недоступен")
			return
		}
		httpcommon.WriteJSON(w, 200, struct {
			Items []productDTO `json:"items"`
			Total int          `json:"total"`
		}{products, total})
	})
	mux.HandleFunc("GET /api/products/selection", catalogSelection(pool))
	mux.HandleFunc("GET /api/products/filters", catalogFacets(pool, false))
	mux.HandleFunc("GET /api/products/snapshot", catalogSnapshot(pool))
	mux.HandleFunc("GET /api/products/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !httpcommon.ValidUUID(id) {
			httpcommon.Fail(w, 400, "validation_error", "Некорректный идентификатор товара")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		p, err := readProduct(pool.QueryRow(ctx, `SELECT `+productColumns+`
			FROM catalog.product_details p WHERE product_id=$1::uuid`, id))
		if errors.Is(err, pgx.ErrNoRows) {
			httpcommon.Fail(w, 404, "not_found", "Товар не найден")
			return
		}
		if err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Каталог временно недоступен")
			return
		}
		p.Details.Location = ""
		p.Details.ReviewNotes = ""
		httpcommon.WriteJSON(w, 200, p)
	})
	return httpcommon.Secure(mux)
}
