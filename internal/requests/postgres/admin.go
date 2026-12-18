package postgres

import (
	"context"
	"encoding/json/v2"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"tireshop/internal/requests"
)

var ErrVersion = errors.New("stale version")
var ErrStock = errors.New("insufficient stock")

type AdminItem struct {
	UnitLabel    string `json:"unit_label"`
	ProductID    string `json:"product_id"`
	Name         string `json:"name"`
	Quantity     int64  `json:"quantity"`
	UnitPriceRub int64  `json:"unit_price_rub"`
}
type AdminRequest struct {
	Day          string          `json:"day,omitempty"`
	Channel      string          `json:"channel"`
	Marketplace  string          `json:"marketplace"`
	Seller       string          `json:"seller"`
	SoldAt       *time.Time      `json:"sold_at"`
	ID           string          `json:"id"`
	CustomerName string          `json:"customer_name"`
	Phone        string          `json:"phone"`
	Comment      string          `json:"comment"`
	Status       requests.Status `json:"status"`
	Version      int64           `json:"version"`
	TotalRub     int64           `json:"total_rub"`
	CreatedAt    time.Time       `json:"created_at"`
	Items        []AdminItem     `json:"items"`
}
type AdminEvent struct {
	Actor     string       `json:"actor"`
	CreatedAt time.Time    `json:"created_at"`
	Comment   string       `json:"comment"`
	Before    AdminRequest `json:"before"`
	After     AdminRequest `json:"after"`
}
type AdminDetail struct {
	Request AdminRequest `json:"request"`
	History []AdminEvent `json:"history"`
}
type AdminEdit struct {
	Version int64           `json:"version"`
	Status  requests.Status `json:"status"`
	Comment string          `json:"comment"`
	Items   []struct {
		ProductID string `json:"product_id"`
		Quantity  int64  `json:"quantity"`
	} `json:"items,omitzero"`
}

const adminColumns = `request_id::text,coalesce(customer_name,''),coalesce(phone,''),comment,status,version,total_rub,created_at,channel,marketplace,seller,sold_at`

func scanRequest(row pgx.Row, list bool) (AdminRequest, error) {
	var v AdminRequest
	fields := []any{&v.ID, &v.CustomerName, &v.Phone, &v.Comment, &v.Status, &v.Version, &v.TotalRub, &v.CreatedAt, &v.Channel, &v.Marketplace, &v.Seller, &v.SoldAt}
	if list {
		fields = append(fields, &v.Day)
	}
	err := row.Scan(fields...)
	v.Items = []AdminItem{}
	return v, err
}
func loadAdmin(ctx context.Context, tx pgx.Tx, id string, lock bool) (AdminRequest, error) {
	sql := `SELECT ` + adminColumns + ` FROM requests.requests WHERE request_id=$1::uuid`
	if lock {
		sql += ` FOR UPDATE`
	}
	v, err := scanRequest(tx.QueryRow(ctx, sql, id), false)
	if err != nil {
		return v, err
	}
	rows, err := tx.Query(ctx, `SELECT coalesce(product_id::text,''),name,quantity,unit_price_rub,unit_label FROM requests.request_items WHERE request_id=$1::uuid ORDER BY product_id`, id)
	if err != nil {
		return v, err
	}
	defer rows.Close()
	for rows.Next() {
		var item AdminItem
		if err := rows.Scan(&item.ProductID, &item.Name, &item.Quantity, &item.UnitPriceRub, &item.UnitLabel); err != nil {
			return v, err
		}
		v.Items = append(v.Items, item)
	}
	return v, rows.Err()
}

// Daily sums can exceed JavaScript's safe integer range.
type DayTotal struct {
	Quantity string `json:"quantity"`
	TotalRub string `json:"total_rub"`
}

type AdminListResult struct {
	Daily        map[string]DayTotal `json:"daily"`
	Items        []AdminRequest      `json:"items"`
	CreatedCount int64               `json:"created_count"`
	HasMore      bool                `json:"has_more"`
}

func (s *Store) AdminList(ctx context.Context, offset int, statuses []string, channel string, period *Period) (AdminListResult, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return AdminListResult{}, err
	}
	defer tx.Rollback(ctx)

	out := AdminListResult{Items: []AdminRequest{}, Daily: map[string]DayTotal{}}
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM requests.requests WHERE status='created'`).Scan(&out.CreatedCount); err != nil {
		return out, err
	}
	var start, end *time.Time
	if period != nil {
		start = &period.From
		end = &period.To
	}
	rows, err := tx.Query(ctx, `SELECT `+adminColumns+`,
 to_char(coalesce(sold_at,created_at) AT TIME ZONE 'Asia/Irkutsk','YYYY-MM-DD') FROM requests.requests
		WHERE (COALESCE(cardinality($2::text[]), 0) = 0 OR status = ANY($2::text[])) AND ($3='' OR channel=$3)
        AND ($4::date IS NULL OR ((status != 'delivered' OR sold_at IS NOT NULL) AND coalesce(sold_at,created_at) >= ($4::date::timestamp AT TIME ZONE 'Asia/Irkutsk')
        AND coalesce(sold_at,created_at) < (($5::date+1)::timestamp AT TIME ZONE 'Asia/Irkutsk')))
		ORDER BY coalesce(sold_at,created_at) DESC,request_id DESC LIMIT 51 OFFSET $1`, offset, statuses, channel, start, end)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	var days []string
	for rows.Next() {
		if len(out.Items) == 50 {
			out.HasMore = true
			break
		}
		v, err := scanRequest(rows, true)
		if err != nil {
			return out, err
		}
		if len(days) == 0 || days[len(days)-1] != v.Day {
			days = append(days, v.Day)
		}
		out.Items = append(out.Items, v)
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(days) == 0 {
		return out, err
	}

	// Aggregate across page boundaries, using the same snapshot as the list.
	totals, err := tx.Query(ctx, `SELECT to_char(r.sold_at AT TIME ZONE 'Asia/Irkutsk','YYYY-MM-DD') AS day,
 sum(i.quantity)::text, sum(i.total_rub)::text
 FROM requests.requests r JOIN requests.request_items i USING(request_id)
 WHERE r.status='delivered' AND ($1='' OR r.channel=$1)
 AND (coalesce(cardinality($2::text[]),0)=0 OR r.status=ANY($2::text[]))
 AND to_char(r.sold_at AT TIME ZONE 'Asia/Irkutsk','YYYY-MM-DD')=ANY($3::text[])
 GROUP BY day`, channel, statuses, days)
	if err != nil {
		return out, err
	}
	defer totals.Close()
	for totals.Next() {
		var day string
		var total DayTotal
		if err := totals.Scan(&day, &total.Quantity, &total.TotalRub); err != nil {
			return out, err
		}
		out.Daily[day] = total
	}
	return out, totals.Err()
}
func (s *Store) AdminGet(ctx context.Context, id string) (AdminDetail, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return AdminDetail{}, err
	}
	defer tx.Rollback(ctx)
	v, err := loadAdmin(ctx, tx, id, false)
	if err != nil {
		return AdminDetail{}, err
	}
	out := AdminDetail{Request: v, History: []AdminEvent{}}
	rows, err := tx.Query(ctx, `SELECT actor,created_at,comment,before_snapshot,after_snapshot FROM requests.request_history WHERE request_id=$1::uuid ORDER BY event_id DESC LIMIT 100`, id)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var event AdminEvent
		var before, after []byte
		if err := rows.Scan(&event.Actor, &event.CreatedAt, &event.Comment, &before, &after); err != nil {
			return out, err
		}
		if err := json.Unmarshal(before, &event.Before); err != nil {
			return out, err
		}
		if err := json.Unmarshal(after, &event.After); err != nil {
			return out, err
		}
		out.History = append(out.History, event)
	}
	return out, rows.Err()
}

// Edit holds the request lock while invoking the catalog-owned command. Both
// services' changes share the same commit, including version and audit history.
func (s *Store) AdminEdit(ctx context.Context, id, actor string, in AdminEdit) (AdminRequest, error) {
	in.Comment = strings.TrimSpace(in.Comment)
	if in.Version < 1 || utf8.RuneCountInString(in.Comment) > 2000 || len(in.Items) > 100 {
		return AdminRequest{}, ErrInvalidSubmission
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return AdminRequest{}, err
	}
	defer tx.Rollback(ctx)
	before, err := loadAdmin(ctx, tx, id, true)
	if err != nil {
		return before, err
	}
	if before.Version != in.Version {
		return before, ErrVersion
	}
	if _, err := requests.ChangeStatus(before.Status, in.Status, in.Comment); err != nil {
		return before, ErrInvalidSubmission
	}
	after := before
	if in.Items != nil {
		if before.Status != requests.Created || len(in.Items) == 0 {
			return before, ErrInvalidSubmission
		}
		old := map[string]AdminItem{}
		for _, item := range before.Items {
			old[item.ProductID] = item
		}
		items := make([]AdminItem, 0, len(in.Items))
		seen := map[string]bool{}
		var total int64
		for _, input := range in.Items {
			id := strings.ToLower(input.ProductID)
			if !uuidPattern.MatchString(id) || seen[id] || input.Quantity < 1 || input.Quantity > 10000 {
				return before, ErrInvalidSubmission
			}
			seen[id] = true
			item, exists := old[id]
			if !exists {
				item.ProductID = id
				err = tx.QueryRow(ctx, `SELECT name,unit_price_rub,unit_label FROM catalog.request_products_v1 WHERE product_id=$1::uuid AND is_available`, id).Scan(&item.Name, &item.UnitPriceRub, &item.UnitLabel)
				if errors.Is(err, pgx.ErrNoRows) {
					return before, ErrInvalidSubmission
				}
				if err != nil {
					return before, err
				}
			}
			item.Quantity = input.Quantity
			if item.UnitPriceRub > requests.MaxAmount/item.Quantity || total > requests.MaxAmount-item.UnitPriceRub*item.Quantity {
				return before, ErrInvalidSubmission
			}
			total += item.UnitPriceRub * item.Quantity
			items = append(items, item)
		}
		after.Items = items
		after.TotalRub = total
		if _, err = tx.Exec(ctx, `DELETE FROM requests.request_items WHERE request_id=$1::uuid`, id); err != nil {
			return before, err
		}
		for _, item := range items {
			if _, err = tx.Exec(ctx, `INSERT INTO requests.request_items(request_id,product_id,name,quantity,unit_price_rub,total_rub,unit_label) VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7)`, id, item.ProductID, item.Name, item.Quantity, item.UnitPriceRub, item.Quantity*item.UnitPriceRub, item.UnitLabel); err != nil {
				return before, err
			}
		}
	}
	if before.Status == requests.Created && in.Status == requests.Delivery {
		items := make([]requests.RequestedItem, len(after.Items))
		for i, line := range after.Items {
			items[i] = requests.RequestedItem{ProductID: line.ProductID, Quantity: line.Quantity}
		}
		if err := dispatch(ctx, tx, items); err != nil {
			return before, err
		}
	}
	after.Status = in.Status
	after.Version++
	if err = tx.QueryRow(ctx, `UPDATE requests.requests SET status=$2,total_rub=$3,version=version+1,
 sold_at=CASE WHEN status='delivery' AND $2='delivered' THEN now() ELSE sold_at END
 WHERE request_id=$1::uuid RETURNING sold_at`, id, after.Status, after.TotalRub).Scan(&after.SoldAt); err != nil {
		return before, err
	}
	b, err := json.Marshal(before)
	if err != nil {
		return before, err
	}
	a, err := json.Marshal(after)
	if err != nil {
		return before, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO requests.request_history(request_id,actor,comment,before_snapshot,after_snapshot) VALUES($1::uuid,$2,$3,$4::jsonb,$5::jsonb)`, id, actor, in.Comment, b, a); err != nil {
		return before, err
	}
	if err = tx.Commit(ctx); err != nil {
		return before, err
	}
	return after, nil
}

func dispatch(ctx context.Context, tx pgx.Tx, items []requests.RequestedItem) error {
	ids := []string{}
	quantities := []int64{}
	for _, item := range items {
		ids = append(ids, item.ProductID)
		quantities = append(quantities, item.Quantity)
	}
	if _, err := tx.Exec(ctx, `SELECT catalog.dispatch_v1($1::uuid[],$2::bigint[])`, ids, quantities); err != nil {
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "P0001" {
			return ErrStock
		}
		return err
	}
	return nil
}
