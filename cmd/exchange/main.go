package main

import (
	"context"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/exchangeapi"
	"tireshop/internal/runtimeapp"
)

func main() {
	if err := runtimeapp.Run("exchange", "127.0.0.1:8083", newHandler); err != nil {
		log.Fatal(err)
	}
}

func newHandler(ctx context.Context, pool *pgxpool.Pool) (http.Handler, func(), error) {
	handler, err := exchangeapi.Exchange(ctx, pool, runtimeapp.Origins())
	return handler, nil, err
}
