package main

import (
	"context"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/requestsapi"
	"tireshop/internal/runtimeapp"
)

func main() {
	if err := runtimeapp.Run("requests", "127.0.0.1:8082", newHandler); err != nil {
		log.Fatal(err)
	}
}

func newHandler(_ context.Context, pool *pgxpool.Pool) (http.Handler, func(), error) {
	return requestsapi.Requests(pool, runtimeapp.Origins()), nil, nil
}
