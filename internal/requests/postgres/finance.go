package postgres

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"tireshop/internal/requests"
)

var ErrForeignExpense = errors.New("cannot cancel another employee's expense")

type Period struct{ From, To time.Time }

func ParsePeriod(from, to string) (Period, error) {
	start, err := time.Parse(time.DateOnly, from)
	end, endErr := time.Parse(time.DateOnly, to)
	if err != nil || endErr != nil || start.Year() < 1 || end.Before(start) || end.Sub(start) >= 366*24*time.Hour {
		return Period{}, ErrInvalidSubmission
	}
	return Period{start, end}, nil
}

type ExpenseInput struct {
	ID       string `json:"id"`
	Day      string `json:"day"`
	Amount   int64  `json:"amount_rub"`
	Category string `json:"category"`
	Comment  string `json:"comment"`
}

type Expense struct {
	ExpenseInput
	Author      string     `json:"author"`
	CreatedAt   time.Time  `json:"created_at"`
	CancelledAt *time.Time `json:"cancelled_at"`
	CancelledBy string     `json:"cancelled_by"`
	Reason      string     `json:"reason"`
}

func validCategory(category string) bool {
	switch category {
	case "purchase", "shipping", "rent", "payroll", "advertising", "fees", "other":
		return true
	}
	return false
}

func (s *Store) AddExpense(ctx context.Context, actor string, in ExpenseInput) error {
	in.Comment = strings.TrimSpace(in.Comment)
	day, err := time.Parse(time.DateOnly, in.Day)
	if err != nil || day.Year() < 1 || !validCategory(in.Category) || !uuidPattern.MatchString(in.ID) || in.Amount < 1 || in.Amount > requests.MaxAmount || !validText(in.Comment, 0, 1000) {
		return ErrInvalidSubmission
	}
	tag, err := s.pool.Exec(ctx, `INSERT INTO requests.expenses(expense_id,spent_on,amount_rub,category,comment,author)
 SELECT $1,$2::date,$3,$4,$5,$6 WHERE $2::date <= (now() AT TIME ZONE 'Asia/Irkutsk')::date
 ON CONFLICT DO NOTHING`, in.ID, day, in.Amount, in.Category, in.Comment, actor)
	if err != nil || tag.RowsAffected() == 1 {
		return err
	}
	// Immutable inputs distinguish a retry after a lost response from key reuse.
	var same bool
	err = s.pool.QueryRow(ctx, `SELECT (spent_on,amount_rub,category,comment,author)=($2::date,$3,$4,$5,$6)
 FROM requests.expenses WHERE expense_id=$1`, in.ID, day, in.Amount, in.Category, in.Comment, actor).Scan(&same)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrInvalidSubmission
	}
	if err != nil {
		return err
	}
	if !same {
		return ErrIdempotencyConflict
	}
	return nil
}

func (s *Store) CancelExpense(ctx context.Context, id, actor string, admin bool, reason string) error {
	reason = strings.TrimSpace(reason)
	if !uuidPattern.MatchString(id) || !validText(reason, 1, 500) {
		return ErrInvalidSubmission
	}
	tag, err := s.pool.Exec(ctx, `UPDATE requests.expenses SET cancelled_at=now(),cancelled_by=$2,reason=$3
 WHERE expense_id=$1 AND cancelled_at IS NULL AND (author=$2 OR $4)`, id, actor, reason, admin)
	if err != nil || tag.RowsAffected() == 1 {
		return err
	}
	var author string
	if err = s.pool.QueryRow(ctx, `SELECT author FROM requests.expenses WHERE expense_id=$1`, id).Scan(&author); err != nil {
		return err
	}
	if !admin && author != actor {
		return ErrForeignExpense
	}
	return ErrVersion
}

// Sums are decimal strings because daily turnover may exceed JS safe integers.
type FinanceGroup struct {
	Day      string `json:"day"`
	Channel  string `json:"channel"`
	Category string `json:"category"`
	Amount   string `json:"amount_rub"`
	Sales    int64  `json:"sales"`
	Quantity int64  `json:"quantity"`
}

func (s *Store) Finance(ctx context.Context, p Period) ([]FinanceGroup, error) {
	rows, err := s.pool.Query(ctx, `
 SELECT to_char(r.sold_at AT TIME ZONE 'Asia/Irkutsk','YYYY-MM-DD'),r.channel,'',
        sum(i.total_rub)::text,count(DISTINCT r.request_id),sum(i.quantity)::bigint
 FROM requests.requests r JOIN requests.request_items i USING(request_id)
 WHERE r.status='delivered' AND r.sold_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Irkutsk')
 AND r.sold_at < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Irkutsk')
 GROUP BY 1,2
 UNION ALL
 SELECT to_char(spent_on,'YYYY-MM-DD'),'',category,sum(amount_rub)::text,0,0
 FROM requests.expenses WHERE cancelled_at IS NULL AND spent_on BETWEEN $1 AND $2
 GROUP BY 1,3 ORDER BY 1,2,3`, p.From, p.To)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[FinanceGroup])
}

type ExpensePage struct {
	Items   []Expense `json:"items"`
	HasMore bool      `json:"has_more"`
}

func (s *Store) Expenses(ctx context.Context, p Period, category, author, status string, offset int) (ExpensePage, error) {
	var out ExpensePage
	if (category != "" && !validCategory(category)) || !validText(author, 0, 80) || (status != "" && status != "active" && status != "cancelled") {
		return out, ErrInvalidSubmission
	}
	rows, err := s.pool.Query(ctx, `SELECT expense_id::text,to_char(spent_on,'YYYY-MM-DD'),amount_rub,category,comment,
 author,created_at,cancelled_at,coalesce(cancelled_by,''),reason
 FROM requests.expenses WHERE spent_on BETWEEN $1 AND $2 AND ($3='' OR category=$3)
 AND ($4='' OR strpos(author,lower($4))>0) AND ($5='' OR (cancelled_at IS NULL)=($5='active'))
 ORDER BY spent_on DESC,created_at DESC,expense_id DESC LIMIT 26 OFFSET $6`, p.From, p.To, category, strings.TrimSpace(author), status, offset)
	if err != nil {
		return out, err
	}
	out.Items, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Expense])
	if len(out.Items) > 25 {
		out.Items = out.Items[:25]
		out.HasMore = true
	}
	return out, err
}
