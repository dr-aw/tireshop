package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
)

type TaskInput struct {
	ID      string `json:"id"`
	Version int64  `json:"version"`
	Title   string `json:"title"`
	Person  string `json:"person"`
	Contact string `json:"contact"`
	Source  string `json:"source"`
	Note    string `json:"note"`
	Day     string `json:"day"`
	Done    bool   `json:"done"`
}

type Task struct {
	TaskInput
	Author    string    `json:"author"`
	UpdatedBy string    `json:"updated_by"`
	UpdatedAt time.Time `json:"updated_at"`
}

type TaskFilter struct {
	Query  string
	Status string
	Day    string
	Offset int
}

type TaskPage struct {
	Items   []Task `json:"items"`
	HasMore bool   `json:"has_more"`
	Total   int64  `json:"total"`
}

type TaskDay struct {
	Day   string `json:"day"`
	Total int64  `json:"total"`
	Done  int64  `json:"done"`
}

const taskColumns = `task_id::text, version, title, person, contact, source, note,
    coalesce(to_char(assigned_on, 'YYYY-MM-DD'), ''), done, author, updated_by, updated_at`

func scanTask(row pgx.Row) (Task, error) {
	var task Task
	err := row.Scan(&task.ID, &task.Version, &task.Title, &task.Person, &task.Contact, &task.Source,
		&task.Note, &task.Day, &task.Done, &task.Author, &task.UpdatedBy, &task.UpdatedAt)
	return task, err
}

func parseTaskDay(value string) (time.Time, error) {
	day, err := time.Parse(time.DateOnly, value)
	if err != nil || day.Year() < 1 {
		return time.Time{}, ErrInvalidSubmission
	}
	return day, nil
}

func (s *Store) SaveTask(ctx context.Context, actor string, in TaskInput, create bool) (Task, error) {
	in.Title = strings.TrimSpace(in.Title)
	in.Person = strings.TrimSpace(in.Person)
	in.Contact = strings.TrimSpace(in.Contact)
	in.Source = strings.TrimSpace(in.Source)
	in.Note = strings.TrimSpace(in.Note)
	if !uuidPattern.MatchString(in.ID) || (create && in.Version != 0) || (!create && in.Version < 1) ||
		!validText(in.Title, 1, 300) || !validText(in.Person, 0, 200) ||
		!validText(in.Contact, 0, 200) || !validText(in.Source, 0, 100) || !validText(in.Note, 0, 2000) {
		return Task{}, ErrInvalidSubmission
	}
	var day *time.Time
	if in.Day != "" {
		parsed, err := parseTaskDay(in.Day)
		if err != nil {
			return Task{}, err
		}
		day = &parsed
	}
	if create {
		in.ID = strings.ToLower(in.ID)
		return s.createTask(ctx, actor, in, day)
	}

	task, err := scanTask(s.pool.QueryRow(ctx, `UPDATE requests.tasks
        SET title=$2, person=$3, contact=$4, source=$5, note=$6, assigned_on=$7,
            done=$8, updated_by=$9, updated_at=now(), version=version+1
        WHERE task_id=$1 AND version=$10 RETURNING `+taskColumns,
		in.ID, in.Title, in.Person, in.Contact, in.Source, in.Note, day, in.Done, actor, in.Version))
	if !errors.Is(err, pgx.ErrNoRows) {
		return task, err
	}
	task, err = s.Task(ctx, in.ID)
	if err != nil {
		return task, err
	}
	return task, ErrVersion
}

func (s *Store) createTask(ctx context.Context, actor string, in TaskInput, day *time.Time) (Task, error) {
	// Keep this representation stable so deployed versions can recognize retries.
	payload, err := json.Marshal(in)
	if err != nil {
		return Task{}, err
	}
	hash := sha256.Sum256(payload)
	task, err := scanTask(s.pool.QueryRow(ctx, `INSERT INTO requests.tasks
        (task_id, title, person, contact, source, note, assigned_on, done, author, updated_by, creation_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10)
        ON CONFLICT (task_id) DO NOTHING RETURNING `+taskColumns,
		in.ID, in.Title, in.Person, in.Contact, in.Source, in.Note, day, in.Done, actor, hash[:]))
	if !errors.Is(err, pgx.ErrNoRows) {
		return task, err
	}
	// The INSERT waits for a competing create. A new statement can see the
	// committed task, including any edits already applied to it.
	task, err = scanTask(s.pool.QueryRow(ctx, `SELECT `+taskColumns+` FROM requests.tasks
        WHERE task_id=$1 AND author=$2 AND creation_hash=$3`, in.ID, actor, hash[:]))
	if errors.Is(err, pgx.ErrNoRows) {
		return Task{}, ErrIdempotencyConflict
	}
	return task, err
}

func (s *Store) Task(ctx context.Context, id string) (Task, error) {
	if !uuidPattern.MatchString(id) {
		return Task{}, ErrInvalidSubmission
	}
	return scanTask(s.pool.QueryRow(ctx, `SELECT `+taskColumns+` FROM requests.tasks WHERE task_id=$1`, id))
}

func contactDigits(query string) string {
	if strings.ContainsFunc(query, func(r rune) bool {
		return (r < '0' || r > '9') && !unicode.IsSpace(r) && !strings.ContainsRune("+().-", r)
	}) {
		return ""
	}
	return strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, query)
}

const taskListFilter = ` FROM requests.tasks
    WHERE ($2='' OR done=($2='done'))
    AND CASE $3::text
        WHEN '' THEN true
        WHEN 'undated' THEN assigned_on IS NULL
        WHEN 'overdue' THEN NOT done AND assigned_on < (now() AT TIME ZONE 'Asia/Irkutsk')::date
        ELSE assigned_on=$4::date
    END
    AND ($1='' OR strpos(lower(title),lower($1))>0 OR strpos(lower(person),lower($1))>0
        OR strpos(lower(contact),lower($1))>0 OR strpos(lower(source),lower($1))>0
        OR strpos(lower(note),lower($1))>0
        OR ($5<>'' AND strpos(regexp_replace(contact,'[^0-9]','','g'),$5)>0))`

const taskPageSize = 25

func (s *Store) Tasks(ctx context.Context, filter TaskFilter) (TaskPage, error) {
	if filter.Offset < 0 || (filter.Status != "" && filter.Status != "open" && filter.Status != "done") ||
		!validText(filter.Query, 0, 200) {
		return TaskPage{}, ErrInvalidSubmission
	}
	var day *time.Time
	switch filter.Day {
	case "", "undated", "overdue":
	default:
		parsed, err := parseTaskDay(filter.Day)
		if err != nil {
			return TaskPage{}, err
		}
		day = &parsed
	}
	query := strings.TrimSpace(filter.Query)
	args := []any{query, filter.Status, filter.Day, day, contactDigits(query)}
	// Both reads use the same snapshot, including when the offset is past the end.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return TaskPage{}, err
	}
	defer tx.Rollback(ctx)

	page := TaskPage{Items: make([]Task, 0, taskPageSize)}
	if err = tx.QueryRow(ctx, `SELECT count(*)`+taskListFilter, args...).Scan(&page.Total); err != nil {
		return TaskPage{}, err
	}
	if int64(filter.Offset) < page.Total {
		rows, err := tx.Query(ctx, `SELECT `+taskColumns+taskListFilter+`
            ORDER BY done, CASE WHEN NOT done THEN assigned_on END NULLS LAST,
                CASE WHEN done THEN updated_at END DESC, task_id
            LIMIT $6 OFFSET $7`, append(args, taskPageSize, filter.Offset)...)
		if err != nil {
			return TaskPage{}, err
		}
		defer rows.Close()
		for rows.Next() {
			task, err := scanTask(rows)
			if err != nil {
				return TaskPage{}, err
			}
			page.Items = append(page.Items, task)
		}
		if err = rows.Err(); err != nil {
			return TaskPage{}, err
		}
		page.HasMore = page.Total-int64(filter.Offset) > int64(len(page.Items))
	}
	return page, tx.Commit(ctx)
}

func (s *Store) Calendar(ctx context.Context, p Period) ([]TaskDay, error) {
	rows, err := s.pool.Query(ctx, `SELECT to_char(assigned_on, 'YYYY-MM-DD'), count(*), count(*) FILTER (WHERE done)
        FROM requests.tasks WHERE assigned_on BETWEEN $1 AND $2 GROUP BY assigned_on ORDER BY assigned_on`, p.From, p.To)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[TaskDay])
}
