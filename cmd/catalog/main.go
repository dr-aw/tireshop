package main

import (
	"context"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/httpapi"
	"tireshop/internal/photoupload"
	"tireshop/internal/runtimeapp"
)

func main() {
	if err := runtimeapp.Run("catalog", "127.0.0.1:8081", newHandler); err != nil {
		log.Fatal(err)
	}
}

func newHandler(ctx context.Context, pool *pgxpool.Pool) (http.Handler, func(), error) {
	store, err := photoupload.Configure()
	if err != nil {
		return nil, nil, err
	}
	if store == nil {
		return httpapi.CatalogWithUploads(pool, nil), nil, nil
	}

	worker := photoupload.New(pool, store)
	workerCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		worker.Run(workerCtx)
	}()
	return httpapi.CatalogWithUploads(pool, worker), func() {
		cancel()
		<-done
	}, nil
}
