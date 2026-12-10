package httpapi

import (
	"context"
	"errors"
	"slices"

	"github.com/jackc/pgx/v5"
	"tireshop/internal/photoupload"
)

var errGalleryComposition = errors.New("gallery composition changed")

func saveGallery(ctx context.Context, tx pgx.Tx, id string, order, removed []string) error {
	var current []string
	err := tx.QueryRow(ctx, `SELECT ARRAY(SELECT source_sha256 FROM catalog.product_images
 WHERE product_id=$1 ORDER BY position)`, id).Scan(&current)
	if err != nil {
		return err
	}
	requested := slices.Concat(order, removed)
	existing := slices.Clone(current)
	slices.Sort(existing)
	slices.Sort(requested)
	if !slices.Equal(existing, requested) {
		return errGalleryComposition
	}
	if len(removed) > 0 {
		rows, err := tx.Query(ctx, `DELETE FROM catalog.product_images
 WHERE product_id=$1 AND source_sha256=ANY($2) RETURNING webp_path`, id, removed)
		if err != nil {
			return err
		}
		paths, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		for _, path := range paths {
			if err := photoupload.EnqueueRemoval(ctx, tx, id, path); err != nil {
				return err
			}
		}
	}
	if len(order) == 0 || slices.Equal(current, order) {
		return nil
	}
	// Move positions above the current maximum to avoid collisions while reordering.
	_, err = tx.Exec(ctx, `UPDATE catalog.product_images SET position=position+1+
 (SELECT max(position) FROM catalog.product_images WHERE product_id=$1) WHERE product_id=$1`, id)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE catalog.product_images i SET position=o.n-1
 FROM unnest($2::text[]) WITH ORDINALITY o(hash,n) WHERE i.product_id=$1 AND i.source_sha256=o.hash`, id, order)
	return err
}
