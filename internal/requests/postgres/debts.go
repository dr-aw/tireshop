package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"tireshop/internal/requests"
)

var ErrSaleDebtExists = errors.New("sale already has a debt")

type DebtInput struct {
	ID         string `json:"id"`
	Version    int64  `json:"version"`
	Debtor     string `json:"debtor"`
	Contact    string `json:"contact"`
	Note       string `json:"note"`
	BalanceRub int64  `json:"balance_rub"`
	OpenedOn   string `json:"opened_on"`
	DueOn      string `json:"due_on"`
	RequestID  string `json:"request_id"`
}

type Debt struct {
	DebtInput
	Author        string    `json:"author"`
	UpdatedBy     string    `json:"updated_by"`
	UpdatedAt     time.Time `json:"updated_at"`
	SaleCancelled bool      `json:"sale_cancelled"`
	SaleTotalRub  int64     `json:"sale_total_rub"`
}

type DebtFilter struct {
	Query     string
	Status    string
	OpenedOn  string
	DueOn     string
	RequestID string
	Offset    int
}

type DebtPage struct {
	Items       []Debt `json:"items"`
	HasMore     bool   `json:"has_more"`
	TotalRub    string `json:"total_rub"`
	FilteredRub string `json:"filtered_rub"`
}

const debtColumns = `d.debt_id::text,d.version,d.debtor,d.contact,d.note,d.balance_rub,
 to_char(d.opened_on,'YYYY-MM-DD'),coalesce(to_char(d.due_on,'YYYY-MM-DD'),''),coalesce(d.request_id::text,''),
 d.author,d.updated_by,d.updated_at,coalesce(r.status='cancelled',false),coalesce(r.total_rub,0)`

const debtFrom = ` FROM requests.debts d LEFT JOIN requests.requests r USING (request_id)`
const debtByID = `SELECT ` + debtColumns + debtFrom + ` WHERE d.debt_id=$1::uuid`

func scanDebt(row pgx.Row, extra ...any) (Debt, error) {
	var d Debt
	fields := []any{&d.ID, &d.Version, &d.Debtor, &d.Contact, &d.Note, &d.BalanceRub, &d.OpenedOn, &d.DueOn,
		&d.RequestID, &d.Author, &d.UpdatedBy, &d.UpdatedAt, &d.SaleCancelled, &d.SaleTotalRub}
	err := row.Scan(append(fields, extra...)...)
	return d, err
}

func validDebtDate(value string) bool {
	day, err := time.Parse(time.DateOnly, value)
	return err == nil && day.Year() >= 1
}

func (s *Store) Debt(ctx context.Context, id string) (Debt, error) {
	if !uuidPattern.MatchString(id) {
		return Debt{}, ErrInvalidSubmission
	}
	return scanDebt(s.pool.QueryRow(ctx, debtByID, id))
}

func (s *Store) SaveDebt(ctx context.Context, actor string, in DebtInput, create bool) (Debt, error) {
	in.ID = strings.ToLower(in.ID)
	in.RequestID = strings.ToLower(in.RequestID)
	in.Debtor = strings.TrimSpace(in.Debtor)
	in.Contact = strings.TrimSpace(in.Contact)
	in.Note = strings.TrimSpace(in.Note)
	if !uuidPattern.MatchString(in.ID) || (in.RequestID != "" && !uuidPattern.MatchString(in.RequestID)) ||
		!validText(in.Debtor, 1, 200) || !validText(in.Contact, 0, 200) || !validText(in.Note, 0, 2000) ||
		!validDebtDate(in.OpenedOn) || (in.DueOn != "" && (!validDebtDate(in.DueOn) || in.DueOn < in.OpenedOn)) ||
		in.BalanceRub < 0 || in.BalanceRub > requests.MaxAmount ||
		(create && (in.Version != 0 || in.BalanceRub == 0)) || (!create && in.Version < 1) {
		return Debt{}, ErrInvalidSubmission
	}

	var out Debt
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(tx pgx.Tx) error {
		var err error
		if create {
			out, err = createDebt(ctx, tx, actor, in)
		} else {
			out, err = editDebt(ctx, tx, actor, in)
		}
		return err
	})
	return out, err
}

func createDebt(ctx context.Context, tx pgx.Tx, actor string, in DebtInput) (Debt, error) {
	// The original request's fingerprint stays stable while the debt is edited.
	payload, err := json.Marshal(in)
	if err != nil {
		return Debt{}, err
	}
	hash := sha256.Sum256(payload)
	// Hold a lock on a delivered sale until its debt is saved. Cancellation
	// takes a conflicting row lock. The UNIQUE constraint arbitrates two debts
	// created concurrently for the same sale.
	_, err = tx.Exec(ctx, `INSERT INTO requests.debts
 (debt_id, debtor, contact, note, balance_rub, opened_on, due_on, request_id, author, updated_by, create_hash)
 SELECT $1::uuid,$2,$3,$4,$5,$6::text::date,NULLIF($7,'')::date,NULLIF($8,'')::uuid,$9,$9,$10
 WHERE $6::text::date <= (statement_timestamp() AT TIME ZONE 'Asia/Irkutsk')::date
 AND ($8='' OR EXISTS (
     SELECT 1 FROM requests.requests r WHERE r.request_id=NULLIF($8,'')::uuid AND r.status='delivered'
     AND (r.sold_at AT TIME ZONE 'Asia/Irkutsk')::date=$6::text::date AND r.total_rub >= $5 FOR SHARE
 )) ON CONFLICT (debt_id) DO NOTHING`,
		in.ID, in.Debtor, in.Contact, in.Note, in.BalanceRub, in.OpenedOn, in.DueOn, in.RequestID, actor, hash[:])
	var conflict *pgconn.PgError
	if errors.As(err, &conflict) && conflict.Code == "23505" && conflict.ConstraintName == "debts_request_id_key" {
		return Debt{}, ErrSaleDebtExists
	}
	if err != nil {
		return Debt{}, err
	}

	// A new READ COMMITTED snapshot sees the original insertion after a
	// conflicting insert finishes, including a retry after sale cancellation.
	var same bool
	out, err := scanDebt(tx.QueryRow(ctx, `SELECT `+debtColumns+`,d.create_hash=$2 AND d.author=$3`+debtFrom+
		` WHERE d.debt_id=$1::uuid`, in.ID, hash[:], actor), &same)
	if errors.Is(err, pgx.ErrNoRows) {
		return Debt{}, ErrInvalidSubmission
	}
	if err != nil {
		return Debt{}, err
	}
	if !same {
		return Debt{}, ErrIdempotencyConflict
	}
	return out, nil
}

func editDebt(ctx context.Context, tx pgx.Tx, actor string, in DebtInput) (Debt, error) {
	var soldOn string
	current, err := scanDebt(tx.QueryRow(ctx, `SELECT `+debtColumns+`,
 coalesce(to_char(r.sold_at AT TIME ZONE 'Asia/Irkutsk','YYYY-MM-DD'),'')`+debtFrom+
		` WHERE d.debt_id=$1::uuid FOR UPDATE OF d`, in.ID), &soldOn)
	if err != nil {
		return Debt{}, err
	}
	if current.Version != in.Version {
		return current, ErrVersion
	}
	if current.RequestID != in.RequestID ||
		(current.RequestID != "" && (in.OpenedOn != soldOn || in.BalanceRub > current.SaleTotalRub)) {
		return current, ErrInvalidSubmission
	}

	tag, err := tx.Exec(ctx, `UPDATE requests.debts SET debtor=$2,contact=$3,note=$4,balance_rub=$5,
 opened_on=$6::text::date,due_on=NULLIF($7,'')::date,updated_by=$8,updated_at=statement_timestamp(),version=version+1
 WHERE debt_id=$1::uuid AND $6::text::date <= (statement_timestamp() AT TIME ZONE 'Asia/Irkutsk')::date`,
		in.ID, in.Debtor, in.Contact, in.Note, in.BalanceRub, in.OpenedOn, in.DueOn, actor)
	if err != nil {
		return Debt{}, err
	}
	if tag.RowsAffected() == 0 {
		return current, ErrInvalidSubmission
	}
	return scanDebt(tx.QueryRow(ctx, debtByID, in.ID))
}

// Keep the sum and page predicates identical. strpos treats wildcard
// characters as literals and the phone search also accepts formatted digits.
const debtMatches = `($1='' OR strpos(lower(d.debtor),lower($1))>0 OR strpos(lower(d.contact),lower($1))>0
 OR strpos(lower(d.note),lower($1))>0 OR ($6<>'' AND strpos(regexp_replace(d.contact,'[^0-9]','','g'),$6)>0))
 AND ($2='' OR (d.balance_rub>0)=($2='open'))
 AND ($3='' OR d.opened_on=NULLIF($3,'')::date) AND ($4='' OR d.due_on=NULLIF($4,'')::date)
 AND ($5='' OR d.request_id=NULLIF($5,'')::uuid)`

const debtPageSize = 25

func (s *Store) Debts(ctx context.Context, filter DebtFilter) (DebtPage, error) {
	if !validText(filter.Query, 0, 200) || filter.Offset < 0 ||
		(filter.Status != "" && filter.Status != "open" && filter.Status != "paid") ||
		(filter.OpenedOn != "" && !validDebtDate(filter.OpenedOn)) || (filter.DueOn != "" && !validDebtDate(filter.DueOn)) ||
		(filter.RequestID != "" && !uuidPattern.MatchString(filter.RequestID)) {
		return DebtPage{}, ErrInvalidSubmission
	}

	out := DebtPage{Items: []Debt{}}
	args := []any{strings.TrimSpace(filter.Query), filter.Status, filter.OpenedOn, filter.DueOn, filter.RequestID, contactDigits(filter.Query)}
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT coalesce(sum(d.balance_rub),0)::text,
 coalesce(sum(d.balance_rub) FILTER (WHERE `+debtMatches+`),0)::text FROM requests.debts d`, args...).
			Scan(&out.TotalRub, &out.FilteredRub); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT `+debtColumns+debtFrom+` WHERE `+debtMatches+`
 ORDER BY (d.balance_rub>0) DESC,d.due_on ASC NULLS LAST,d.opened_on DESC,d.debt_id
 LIMIT $7 OFFSET $8`, append(args, debtPageSize+1, filter.Offset)...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			d, err := scanDebt(rows)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, d)
		}
		return rows.Err()
	})
	if err != nil {
		return DebtPage{}, err
	}
	if len(out.Items) > debtPageSize {
		out.Items = out.Items[:debtPageSize]
		out.HasMore = true
	}
	return out, nil
}
