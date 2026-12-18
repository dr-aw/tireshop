package httpapi

import (
	"encoding/json/jsontext"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
	"tireshop/internal/storefront"
)

func readStorefrontOrder(pool *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var result struct {
			Version int64          `json:"version"`
			Items   jsontext.Value `json:"items"`
		}
		// A single statement keeps the version and the full list consistent.
		err := pool.QueryRow(r.Context(), `
			SELECT version, (SELECT coalesce(jsonb_agg(jsonb_build_object(
				'id', p.product_id, 'name', p.name, 'sku', coalesce(p.sku, ''),
				'stock', p.stock, 'available', p.is_available,
				'image_url', (SELECT webp_path FROM catalog.product_images i
					WHERE i.product_id = p.product_id ORDER BY position LIMIT 1)
			) ORDER BY pin.position), '[]'::jsonb)
			FROM catalog.storefront_pins pin JOIN catalog.products p USING(product_id))
			FROM catalog.storefront_order`).Scan(&result.Version, &result.Items)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		httpcommon.WriteJSON(w, 200, result)
	}
}

type storefrontOrderEdit struct {
	Version int64    `json:"version"`
	IDs     []string `json:"product_ids"`
}

func (edit storefrontOrderEdit) valid() bool {
	if edit.Version < 1 || edit.IDs == nil || len(edit.IDs) > 1000 {
		return false
	}
	seen := make(map[string]bool, len(edit.IDs))
	for i, id := range edit.IDs {
		id = strings.ToLower(id)
		if !httpcommon.ValidUUID(id) || seen[id] {
			return false
		}
		seen[id] = true
		edit.IDs[i] = id
	}
	return true
}

func saveStorefrontOrder(pool *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var edit storefrontOrderEdit
		if !httpcommon.AdminBody(w, r, &edit) {
			return
		}
		if !edit.valid() {
			httpcommon.Fail(w, 422, "validation_error", "Проверьте версию и список товаров. Можно закрепить до 1000 разных товаров.")
			return
		}
		ctx := r.Context()
		tx, err := pool.Begin(ctx)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		defer tx.Rollback(ctx)
		tag, err := tx.Exec(ctx, "UPDATE catalog.storefront_order SET version=version+1 WHERE version=$1", edit.Version)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		if tag.RowsAffected() != 1 {
			httpcommon.Fail(w, 409, "version_conflict", "Порядок уже изменён. Загрузите актуальный список.")
			return
		}

		// Keep existing pins across stock changes, but only add items on sale.
		var count int
		err = tx.QueryRow(ctx, `SELECT count(*) FROM (
			SELECT p.product_id FROM catalog.products p
			LEFT JOIN catalog.storefront_pins pin USING(product_id)
			WHERE p.product_id = ANY($1::uuid[])
			  AND (pin.position IS NOT NULL OR (p.is_available AND p.stock > 0))
			ORDER BY p.product_id FOR SHARE OF p
		) AS eligible`, edit.IDs).Scan(&count)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		if count != len(edit.IDs) {
			httpcommon.Fail(w, 422, "validation_error", "Закрепить можно только товары в продаже. Проверьте наличие выбранных товаров.")
			return
		}
		if _, err = tx.Exec(ctx, "DELETE FROM catalog.storefront_pins"); err != nil {
			httpdberror.Write(w, err)
			return
		}
		_, err = tx.Exec(ctx, `INSERT INTO catalog.storefront_pins(product_id,position)
			SELECT id, ord FROM unnest($1::uuid[]) WITH ORDINALITY AS pins(id,ord)`, edit.IDs)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		if err = tx.Commit(ctx); err != nil {
			httpdberror.Write(w, err)
			return
		}
		storefront.RequestPublication(ctx)
		httpcommon.WriteJSON(w, 200, map[string]int64{"version": edit.Version + 1})
	}
}
