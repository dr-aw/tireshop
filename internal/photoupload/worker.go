package photoupload

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"tireshop/internal/productmedia"
	"tireshop/internal/storefront"
)

type Worker struct {
	Pool  *pgxpool.Pool
	Store Storage
	wake  chan struct{}
}

func New(pool *pgxpool.Pool, store Storage) *Worker {
	return &Worker{Pool: pool, Store: store, wake: make(chan struct{}, 1)}
}
func (w *Worker) Wake() {
	select {
	case w.wake <- struct{}{}:
	default:
	}
}
func (w *Worker) Run(ctx context.Context) {
	for ctx.Err() == nil {
		jobCtx, cancel := context.WithTimeout(ctx, 3*time.Minute)
		handled, err := w.process(jobCtx)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Print("catalog photo queue temporarily unavailable")
		}
		if handled && err == nil {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-w.wake:
		case <-time.After(5 * time.Second):
		}
	}
}

// One transaction-scoped lock bounds encoding across all catalog replicas and
// releases the job automatically if the instance exits before commit.
func (w *Worker) process(ctx context.Context) (bool, error) {
	tx, e := w.Pool.Begin(ctx)
	if e != nil {
		return false, e
	}
	defer tx.Rollback(ctx)
	var locked bool
	if e = tx.QueryRow(ctx, "SELECT pg_try_advisory_xact_lock(42113,10)").Scan(&locked); e != nil || !locked {
		return false, e
	}
	if handled, err := w.cleanup(ctx, tx); handled || err != nil {
		return handled, err
	}
	var id, name, hash string
	var product, sku *string
	var attempts int
	e = tx.QueryRow(ctx, `SELECT id::text,product_id::text,sku,source_name,source_hash,attempts FROM catalog.photo_uploads
 WHERE status='pending' AND available_at<=now() ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`).Scan(&id, &product, &sku, &name, &hash, &attempts)
	if errors.Is(e, pgx.ErrNoRows) {
		return false, nil
	}
	if e != nil {
		return false, e
	}
	fail := func(message string, retry bool) (bool, error) {
		status := "failed"
		if retry && attempts < 3 {
			status = "pending"
		}
		_, err := tx.Exec(ctx, `UPDATE catalog.photo_uploads SET status=$2,error_message=$3,attempts=attempts+1,
  available_at=now()+interval '5 seconds'*(attempts+1) WHERE id=$1`, id, status, message)
		if err != nil {
			return false, err
		}
		return true, tx.Commit(ctx)
	}
	original := OriginalKey(product == nil, hash)
	raw, e := w.Store.Original(ctx, original)
	if e != nil {
		return fail("Хранилище оригиналов временно недоступно", true)
	}
	if fmt.Sprintf("%x", sha256.Sum256(raw)) != hash {
		return fail("Контрольная сумма оригинала не совпала", false)
	}
	if product == nil {
		full, err := productmedia.RenderFull(raw)
		if err != nil {
			return fail("Не удалось обработать изображение. Проверьте формат и размеры.", false)
		}
		if err = w.Store.SaveWebP(ctx, MaterialKey(hash), full); err != nil {
			return fail("Сохранение изображения временно недоступно", true)
		}
	} else {
		variants, e := productmedia.Render(raw)
		if e != nil {
			return fail("Не удалось обработать фотографию. Проверьте формат и размеры.", false)
		}
		prefix := "media/v4/" + *sku + "/" + hash + "/upload-v1/"
		for _, v := range []struct {
			name string
			data []byte
		}{{"small.webp", variants.Small}, {"catalog.webp", variants.Catalog}, {"full.webp", variants.Full}} {
			if e = w.Store.SaveWebP(ctx, prefix+v.name, v.data); e != nil {
				return fail("Сохранение вариантов временно недоступно", true)
			}
		}
		var current string
		if e = tx.QueryRow(ctx, "SELECT sku FROM catalog.products WHERE product_id=$1 FOR UPDATE", *product).Scan(&current); e != nil {
			return false, e
		}
		if current != *sku {
			return fail("Артикул товара изменился. Загрузите файл повторно.", false)
		}
		_, e = tx.Exec(ctx, `INSERT INTO catalog.product_images(product_id,position,source_path,source_sha256,webp_path,width,height)
 SELECT $1,coalesce(max(position)+1,0),$2,$3,$4,$5,$6 FROM catalog.product_images WHERE product_id=$1
 ON CONFLICT(product_id,source_sha256) DO NOTHING`, *product, name, hash, "/"+prefix+"full.webp", variants.Width, variants.Height)
		if e != nil {
			return false, e
		}
	}
	_, e = tx.Exec(ctx, "UPDATE catalog.photo_uploads SET status='ready',error_message='' WHERE id=$1", id)
	if e != nil {
		return false, e
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	if product != nil {
		storefront.RequestPublication(ctx)
	} else if err := w.Store.DeleteOriginal(ctx, original); err != nil {
		log.Print("temporary material image left for bucket lifecycle cleanup")
	}
	return true, nil
}
