package photoupload

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var managedPhoto = regexp.MustCompile(`^/?(media/v4/[a-zA-Z0-9_-]+/[a-f0-9]{64}/(?:upload-v1/)?)(?:full|catalog|small)\.webp$`)

// LockOriginal serializes registration and cleanup of a shared source object.
func LockOriginal(ctx context.Context, tx pgx.Tx, hash string) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,42113))", hash)
	return err
}

// EnqueueRemoval records cleanup in the same transaction as the gallery edit.
func EnqueueRemoval(ctx context.Context, tx pgx.Tx, product, path string) error {
	match := managedPhoto.FindStringSubmatch(path)
	if match == nil {
		return nil
	}
	prefix := match[1]
	// An initial gallery for this SKU must not reattach the deleted photo.
	_, err := tx.Exec(ctx, `DELETE FROM catalog.initial_product_photos i USING catalog.products p
 WHERE p.product_id=$1 AND i.sku=p.sku AND 'media/v4/' || i.sku || '/' || i.source_sha256 || '/'=$2`, product, prefix)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO catalog.photo_cleanup(prefix) VALUES($1) ON CONFLICT(prefix) DO NOTHING`, prefix)
	return err
}

func (w *Worker) cleanup(ctx context.Context, tx pgx.Tx) (bool, error) {
	var prefix string
	err := tx.QueryRow(ctx, `SELECT prefix FROM catalog.photo_cleanup
 WHERE available_at<=now() ORDER BY available_at,prefix LIMIT 1 FOR UPDATE SKIP LOCKED`).Scan(&prefix)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	hash := strings.Split(prefix, "/")[3] // validated media/v4/SKU/hash/ prefix
	if err = LockOriginal(ctx, tx, hash); err != nil {
		return false, err
	}
	// Block gallery and inventory writes between checking references and deleting.
	// NOWAIT lets active catalog edits finish without a lock upgrade deadlock.
	if _, err = tx.Exec(ctx, `LOCK TABLE catalog.product_images, catalog.initial_product_photos IN SHARE MODE NOWAIT`); err != nil {
		return false, err
	}
	keys := []string{prefix + "small.webp", prefix + "catalog.webp", prefix + "full.webp"}
	var referenced bool
	err = tx.QueryRow(ctx, `SELECT
 EXISTS (SELECT 1 FROM catalog.product_images WHERE ltrim(webp_path,'/')=ANY($1))
 OR EXISTS (SELECT 1 FROM catalog.initial_product_photos WHERE 'media/v4/' || sku || '/' || source_sha256 || '/'=$2)`, keys, prefix).Scan(&referenced)
	if err != nil {
		return false, err
	}
	if !referenced {
		var removeOriginal bool
		err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM catalog.photo_uploads WHERE product_id IS NOT NULL AND source_hash=$1)
 AND NOT EXISTS (SELECT FROM catalog.photo_uploads WHERE product_id IS NOT NULL AND source_hash=$1 AND status='pending')
 AND NOT EXISTS (SELECT FROM catalog.product_images WHERE source_sha256=$1)
 AND NOT EXISTS (SELECT FROM catalog.initial_product_photos WHERE source_sha256=$1)`, hash).Scan(&removeOriginal)
		if err != nil {
			return false, err
		}
		deleteCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		for _, key := range keys {
			if err = w.Store.DeleteWebP(deleteCtx, key); err != nil {
				break
			}
		}
		if err == nil && removeOriginal {
			err = w.Store.DeleteOriginal(deleteCtx, hash)
		}
		if err != nil {
			_, err = tx.Exec(ctx, `UPDATE catalog.photo_cleanup SET attempts=LEAST(attempts+1, 60),
 available_at=clock_timestamp()+interval '5 seconds'*LEAST(attempts+1, 60) WHERE prefix=$1`, prefix)
			if err != nil {
				return false, err
			}
			return true, tx.Commit(ctx)
		}
	}
	_, err = tx.Exec(ctx, "DELETE FROM catalog.photo_cleanup WHERE prefix=$1", prefix)
	if err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}
