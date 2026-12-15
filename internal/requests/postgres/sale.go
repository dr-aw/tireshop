package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"strings"

	"tireshop/internal/requests"
)

type SaleItem struct {
	ProductID    string `json:"product_id"`
	Quantity     int64  `json:"quantity"`
	UnitPriceRub int64  `json:"unit_price_rub"`
}

type Sale struct {
	Key         string     `json:"key"`
	Channel     string     `json:"channel"`
	Marketplace string     `json:"marketplace"`
	Comment     string     `json:"comment"`
	Items       []SaleItem `json:"items"`
	TextItem    *TextItem  `json:"text_item,omitzero"`
}

func ManualChannel(channel string) bool {
	return channel == "direct" || channel == "drom" || channel == "avito" || channel == "other"
}

func (s *Store) Sell(ctx context.Context, actor string, in Sale) (Result, error) {
	in.Comment = strings.TrimSpace(in.Comment)
	if !uuidPattern.MatchString(in.Key) || !ManualChannel(in.Channel) ||
		in.Marketplace != "" ||
		!validText(in.Comment, 0, 2000) || len(in.Items) > MaxItems {
		return Result{}, ErrInvalidSubmission
	}
	if in.TextItem != nil {
		if len(in.Items) != 0 || !in.TextItem.Valid() {
			return Result{}, ErrInvalidSubmission
		}
	} else if len(in.Items) == 0 {
		return Result{}, ErrInvalidSubmission
	}
	items := make([]requests.RequestedItem, len(in.Items))
	seen := map[string]bool{}
	for i, line := range in.Items {
		id := strings.ToLower(line.ProductID)
		if !uuidPattern.MatchString(id) || seen[id] || line.Quantity < 1 || line.Quantity > MaxQuantity || line.UnitPriceRub < 1 || line.UnitPriceRub > requests.MaxAmount {
			return Result{}, ErrInvalidSubmission
		}
		seen[id] = true
		items[i] = requests.RequestedItem{ProductID: id, Quantity: line.Quantity, ExpectedUnitPriceRub: line.UnitPriceRub}
	}
	payload, err := json.Marshal(struct {
		Seller string
		Sale   Sale
	}{actor, in})
	if err != nil {
		return Result{}, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Result{}, err
	}
	defer tx.Rollback(ctx)
	replay, err := claimSubmission(ctx, tx, in.Key, sha256.Sum256(payload))
	if err != nil {
		return Result{}, err
	}
	if replay != nil {
		return *replay, nil
	}
	if in.TextItem != nil {
		return insertTextSale(ctx, tx, actor, in)
	}

	// Dispatch locks the rows until commit. Any subsequent validation failure
	// rolls back both stock and the submission key.
	if err := dispatch(ctx, tx, items); err != nil {
		return Result{}, err
	}
	products, err := loadProducts(ctx, tx, items)
	if err != nil {
		return Result{}, err
	}
	for _, line := range items {
		p, ok := products[line.ProductID]
		if !ok || !p.Available {
			return Result{}, ErrStock
		}
		// Staff record the actual sale price without changing the storefront.
		p.UnitPriceRub = line.ExpectedUnitPriceRub
		products[line.ProductID] = p
	}
	quote, err := requests.PrepareQuote(items, products)
	if err != nil {
		return Result{}, ErrInvalidSubmission
	}
	result := Result{Code: "created"}
	err = tx.QueryRow(ctx, `INSERT INTO requests.requests
 (channel,seller,comment,total_rub,status,sold_at)
 VALUES ($1,$2,$3,$4,'delivered',now()) RETURNING request_id::text`,
		in.Channel, actor, in.Comment, quote.TotalRub).Scan(&result.RequestID)
	if err != nil {
		return Result{}, err
	}
	if err = insertItems(ctx, tx, result.RequestID, quote); err != nil {
		return Result{}, err
	}
	return commitSubmission(ctx, tx, in.Key, result)
}
