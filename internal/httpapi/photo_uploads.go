package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
	"tireshop/internal/photoupload"
)

var photoSKU = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)

func uploadRoutes(mux *http.ServeMux, pool *pgxpool.Pool, protect func(http.HandlerFunc) http.HandlerFunc, worker *photoupload.Worker) {
	slots := make(chan struct{}, 2)
	mux.HandleFunc("POST /api/admin/products/{id}/photos", protect(func(w http.ResponseWriter, r *http.Request) {
		if worker == nil {
			httpcommon.Fail(w, 503, "uploads_disabled", "Хранилище фотографий не подключено")
			return
		}
		if !httpcommon.ValidUUID(r.PathValue("id")) {
			httpcommon.Fail(w, 400, "invalid_id", "Некорректный товар")
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			httpcommon.Fail(w, 429, "busy", "Загрузки заняты, повторите позже")
			return
		}
		name, e := url.PathUnescape(r.Header.Get("X-Photo-Name"))
		if e != nil || !utf8.ValidString(name) || name == "" || name == "." || name == ".." || len(name) > 255 || path.Base(name) != name || strings.ContainsAny(name, "\\,") || strings.IndexFunc(name, unicode.IsControl) >= 0 {
			httpcommon.Fail(w, 422, "invalid_name", "Проверьте имя файла (до 255 байт, без запятых)")
			return
		}
		product := r.PathValue("id")
		var sku string
		if e = pool.QueryRow(r.Context(), "SELECT sku FROM catalog.products WHERE product_id=$1", product).Scan(&sku); e != nil {
			httpdberror.Write(w, e)
			return
		}
		if !photoSKU.MatchString(sku) {
			httpcommon.Fail(w, 422, "invalid_sku", "Сохраните артикул из латиницы, цифр, дефиса или подчёркивания")
			return
		}
		raw, e := io.ReadAll(http.MaxBytesReader(w, r.Body, photoupload.MaxBytes))
		if e != nil {
			httpcommon.Fail(w, 413, "body_limit", "Максимальный размер файла — 8 МиБ")
			return
		}
		switch http.DetectContentType(raw) {
		case "image/jpeg", "image/png", "image/webp":
		default:
			httpcommon.Fail(w, 415, "invalid_image", "Выберите JPEG, PNG или WebP")
			return
		}
		hash := fmt.Sprintf("%x", sha256.Sum256(raw))
		tx, e := pool.Begin(r.Context())
		if e != nil {
			httpdberror.Write(w, e)
			return
		}
		defer tx.Rollback(r.Context())
		if e = photoupload.LockOriginal(r.Context(), tx, hash); e != nil {
			httpdberror.Write(w, e)
			return
		}
		if e = worker.Store.SaveOriginal(r.Context(), hash, raw); e != nil {
			httpcommon.Fail(w, 503, "storage_error", "Не удалось сохранить оригинал")
			return
		}
		var id, status string
		e = tx.QueryRow(r.Context(), `INSERT INTO catalog.photo_uploads(product_id,sku,source_name,source_hash)
    SELECT product_id,sku,$3,$4 FROM catalog.products WHERE product_id=$1 AND sku=$2
    ON CONFLICT(product_id,sku,source_hash) DO UPDATE SET
     status=CASE WHEN photo_uploads.status='ready' AND EXISTS (
        SELECT FROM catalog.product_images WHERE product_id=excluded.product_id AND source_sha256=excluded.source_hash
     ) THEN 'ready' ELSE 'pending' END,
     attempts=CASE WHEN photo_uploads.status='failed' THEN 0 ELSE photo_uploads.attempts END,
     available_at=CASE WHEN photo_uploads.status='failed' THEN now() ELSE photo_uploads.available_at END,
     error_message=CASE WHEN photo_uploads.status='failed' THEN '' ELSE photo_uploads.error_message END
    RETURNING id::text,status`, product, sku, name, hash).Scan(&id, &status)
		if errors.Is(e, pgx.ErrNoRows) {
			httpcommon.Fail(w, 409, "version_conflict", "Артикул изменился, обновите карточку")
			return
		}
		if e != nil {
			httpdberror.Write(w, e)
			return
		}
		if e = tx.Commit(r.Context()); e != nil {
			httpdberror.Write(w, e)
			return
		}
		worker.Wake()
		httpcommon.WriteJSON(w, 202, map[string]string{"id": id, "status": status})
	}))
	mux.HandleFunc("GET /api/admin/products/{id}/photos/{job}", protect(func(w http.ResponseWriter, r *http.Request) {
		if !httpcommon.ValidUUID(r.PathValue("id")) || !httpcommon.ValidUUID(r.PathValue("job")) {
			httpcommon.Fail(w, 400, "invalid_id", "Некорректный идентификатор")
			return
		}
		body, e := photoStatus(r.Context(), pool, r.PathValue("id"), r.PathValue("job"))
		if e == nil && body["status"] == "pending" {
			if worker == nil {
				httpcommon.Fail(w, 503, "uploads_disabled", "Обработчик фотографий отключён")
				return
			}
			// Request-based Cloud Run only guarantees CPU while a request is active.
			// Wake the local worker even if another instance accepted the upload.
			worker.Wake()
			tick := time.NewTicker(250 * time.Millisecond)
			defer tick.Stop()
			for range 8 {
				select {
				case <-r.Context().Done():
					return
				case <-tick.C:
				}
				body, e = photoStatus(r.Context(), pool, r.PathValue("id"), r.PathValue("job"))
				if e != nil || body["status"] != "pending" {
					break
				}
			}
		}
		if e != nil {
			httpdberror.Write(w, e)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		httpcommon.WriteJSON(w, 200, body)
	}))
}
func photoStatus(ctx context.Context, pool *pgxpool.Pool, product, id string) (map[string]any, error) {
	var version int64
	var status, message string
	var raw []byte
	err := pool.QueryRow(ctx, `SELECT j.status,j.error_message,p.version,
   (SELECT coalesce(jsonb_agg(jsonb_build_object('id',source_sha256,'url',webp_path) ORDER BY position),'[]'::jsonb)
    FROM catalog.product_images WHERE product_id=p.product_id)
   FROM catalog.photo_uploads j JOIN catalog.products p USING(product_id)
   WHERE j.id=$1 AND p.product_id=$2`, id, product).Scan(&status, &message, &version, &raw)
	if err != nil {
		return nil, err
	}
	var photos []adminPhoto
	if err = json.Unmarshal(raw, &photos); err != nil {
		return nil, err
	}
	return map[string]any{"id": id, "status": status, "error": message, "version": version, "photos": photos}, nil
}
