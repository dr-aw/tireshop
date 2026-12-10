package storefront

import (
	"context"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

// The hourly reconciliation also covers a dispatch lost after the database commit.
func RequestPublication(parent context.Context) {
	token := os.Getenv("STOREFRONT_DISPATCH_TOKEN")
	if token == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(parent), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.github.com/repos/dr-aw/tireshop/actions/workflows/yandex-static.yml/dispatches", strings.NewReader(`{"ref":"main","inputs":{"content_refresh":"true"}}`))
	if err != nil {
		log.Print("storefront dispatch request failed")
		return
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		log.Print("storefront dispatch unavailable; hourly refresh will retry")
		return
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		log.Printf("storefront dispatch HTTP %d; hourly refresh will retry", res.StatusCode)
	}
}
