package postgres

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5/pgconn"
)

type eventWriter interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

// Only a newly inserted event selects recipients. A retry must not notify
// employees who joined after the original publication.
func notify(ctx context.Context, db eventWriter, kind, subject string, revision *string) error {
	_, err := db.Exec(ctx, `WITH event AS (
        INSERT INTO requests.notification_events(kind,subject,revision)
        VALUES ($1,$2,$3) ON CONFLICT (kind,subject) DO NOTHING RETURNING id,kind
    )
    INSERT INTO requests.notification_deliveries(event_id,username,channel,delivered_at)
    SELECT event.id,u.username,c.channel,CASE WHEN c.channel='web' THEN now() END
    FROM event CROSS JOIN requests.admin_users u
    CROSS JOIN LATERAL (
        SELECT 'web' AS channel
        UNION ALL
        SELECT channel FROM requests.notification_subscriptions
        WHERE username=u.username AND kind=event.kind
    ) c
    WHERE u.active AND (event.kind='release' OR u.role IN ('admin','operator'))`, kind, subject, revision)
	return err
}

var ErrReleaseConflict = errors.New("version already published from a different revision")

func (s *Store) NotifyRelease(ctx context.Context, version, revision string) error {
	if err := notify(ctx, s.pool, "release", version, &revision); err != nil {
		return err
	}
	var stored string
	if err := s.pool.QueryRow(ctx, `SELECT revision FROM requests.notification_events
        WHERE kind='release' AND subject=$1`, version).Scan(&stored); err != nil {
		return err
	}
	if stored != revision {
		return ErrReleaseConflict
	}
	return nil
}
