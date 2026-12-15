package postgres

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"tireshop/internal/requests"
)

type TextItem struct {
	Name         string `json:"name"`
	Day          string `json:"day"`
	Quantity     int64  `json:"quantity"`
	UnitPriceRub int64  `json:"unit_price_rub"`
}

func (i TextItem) Valid() bool {
	day, err := time.Parse(time.DateOnly, i.Day)
	return err == nil && day.Year() > 0 && validText(strings.TrimSpace(i.Name), 1, 300) &&
		i.Quantity >= 1 && i.Quantity <= MaxQuantity &&
		i.UnitPriceRub >= 1 && i.UnitPriceRub <= requests.MaxAmount/i.Quantity
}

// Use the actual sale time today and local noon when only a past date is known.
// The catalog is deliberately absent from this write, including for imports.
const insertTextSQL = `
WITH sale AS (
 INSERT INTO requests.requests (seller,channel,comment,total_rub,status,sold_at)
 SELECT $1,$2,$3,$4,'delivered',
        CASE WHEN $5::date = (now() AT TIME ZONE 'Asia/Irkutsk')::date THEN now()
             ELSE ($5::date + time '12:00') AT TIME ZONE 'Asia/Irkutsk' END
 WHERE $5::date <= (now() AT TIME ZONE 'Asia/Irkutsk')::date
 RETURNING request_id
)
INSERT INTO requests.request_items(request_id,name,quantity,unit_price_rub,total_rub)
SELECT request_id,$6,$7,$8,$4 FROM sale RETURNING request_id::text`

func (i TextItem) args(actor, channel, comment string) []any {
	day, _ := time.Parse(time.DateOnly, i.Day)
	return []any{actor, channel, comment, i.Quantity * i.UnitPriceRub, day, strings.TrimSpace(i.Name), i.Quantity, i.UnitPriceRub}
}

func insertTextSale(ctx context.Context, tx pgx.Tx, actor string, in Sale) (Result, error) {
	result := Result{Code: "created"}
	err := tx.QueryRow(ctx, insertTextSQL, in.TextItem.args(actor, in.Channel, in.Comment)...).Scan(&result.RequestID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Result{}, ErrInvalidSubmission
	}
	if err != nil {
		return Result{}, err
	}
	return commitSubmission(ctx, tx, in.Key, result)
}
