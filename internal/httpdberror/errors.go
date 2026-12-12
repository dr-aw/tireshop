package httpdberror

import (
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"tireshop/internal/httpcommon"
	"tireshop/internal/requests/postgres"
)

func Write(w http.ResponseWriter, err error) {
	var constraint *pgconn.PgError
	if errors.As(err, &constraint) && constraint.Code == "23514" && (constraint.ConstraintName == "tyre_specs_diameter_range" || constraint.ConstraintName == "wheel_specs_diameter_range") {
		httpcommon.Fail(w, 422, "validation_error", "Посадочный диаметр должен быть от 11 до 25 дюймов включительно")
		return
	}
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		httpcommon.Fail(w, 404, "not_found", "Запись не найдена")
	case errors.Is(err, postgres.ErrVersion):
		httpcommon.Fail(w, 409, "version_conflict", "Запись уже изменена. Обновите данные перед новой правкой")
	case errors.Is(err, postgres.ErrStock):
		httpcommon.Fail(w, 409, "insufficient_stock", "Заявка не сохранена, статус не изменён. Текущих остатков недостаточно: они могли измениться после открытия заявки. Проверьте обновлённые остатки и количество позиций.")
	case errors.Is(err, postgres.ErrInvalidSubmission):
		httpcommon.Fail(w, 422, "validation_error", "Проверьте состав, статус и комментарий отмены")
	default:
		httpcommon.Fail(w, 503, "unavailable", "Результат операции не подтверждён. Обновите запись перед повтором")
	}
}
