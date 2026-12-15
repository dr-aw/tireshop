package photoupload

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Register reserves a job until the caller stores its original and commits.
// Without a product the image belongs to rich text and can be shared by drafts.
func Register(ctx context.Context, tx pgx.Tx, product, sku, name, hash string) (id, status string, err error) {
	const retry = `
    attempts=CASE WHEN photo_uploads.status='failed' THEN 0 ELSE photo_uploads.attempts END,
    available_at=CASE WHEN photo_uploads.status='failed' THEN now() ELSE photo_uploads.available_at END,
    error_message=CASE WHEN photo_uploads.status='failed' THEN '' ELSE photo_uploads.error_message END
    RETURNING id::text,status`
	if product == "" {
		err = tx.QueryRow(ctx, `INSERT INTO catalog.photo_uploads(source_name,source_hash)
    VALUES ($1,$2) ON CONFLICT(source_hash) WHERE product_id IS NULL DO UPDATE SET
    status=CASE WHEN photo_uploads.status='ready' THEN 'ready' ELSE 'pending' END,`+retry, name, hash).Scan(&id, &status)
		return id, status, err
	}
	if err = LockOriginal(ctx, tx, hash); err != nil {
		return "", "", err
	}
	err = tx.QueryRow(ctx, `INSERT INTO catalog.photo_uploads(product_id,sku,source_name,source_hash)
    SELECT product_id,sku,$3,$4 FROM catalog.products WHERE product_id=$1 AND sku=$2
    ON CONFLICT(product_id,sku,source_hash) DO UPDATE SET
    status=CASE WHEN photo_uploads.status='ready' AND EXISTS (
      SELECT FROM catalog.product_images WHERE product_id=excluded.product_id AND source_sha256=excluded.source_hash
    ) THEN 'ready' ELSE 'pending' END,`+retry, product, sku, name, hash).Scan(&id, &status)
	return id, status, err
}
