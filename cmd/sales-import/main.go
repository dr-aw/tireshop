// sales-import loads the reviewed December 2026 batch outside the catalog exchange.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/csv"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"tireshop/internal/operatordb"
	"tireshop/internal/requests"
	"tireshop/internal/requests/postgres"
)

const (
	batchID        = "f176f962-dfd2-4f6b-9ce8-b295f17855c1"
	reviewedSHA256 = "d04d9e3150fc04235abbdaa6248e54e4068393cab6fcb020f76262ecbc9d2f4c"
	comment        = "импорт расходов от 15.12.2026"
)

type report struct {
	items            []postgres.TextItem
	quantity, amount int64
}

func readReport(src io.Reader) (report, error) {
	r := csv.NewReader(src)
	header, err := r.Read()
	if err != nil || !slices.Equal(header, []string{"day", "name", "quantity", "total_rub"}) {
		return report{}, errors.New("expected CSV header day,name,quantity,total_rub")
	}
	var out report
	for {
		row, err := r.Read()
		if err == io.EOF {
			break
		}
		n := len(out.items) + 2
		if err != nil {
			return report{}, fmt.Errorf("malformed CSV record %d", n)
		}
		q, qe := strconv.ParseInt(row[2], 10, 64)
		total, te := strconv.ParseInt(row[3], 10, 64)
		if qe != nil || te != nil || q <= 0 || total <= 0 || total%q != 0 || total > requests.MaxAmount-out.amount {
			return report{}, fmt.Errorf("invalid quantity or total at record %d", n)
		}
		item := postgres.TextItem{Day: row[0], Name: strings.TrimSpace(row[1]), Quantity: q, UnitPriceRub: total / q}
		if !item.Valid() || item.Day > "2026-12-15" {
			return report{}, fmt.Errorf("invalid sale at record %d", n)
		}
		out.items = append(out.items, item)
		out.quantity += q
		out.amount += total
	}
	if len(out.items) == 0 {
		return report{}, errors.New("empty report")
	}
	return out, nil
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	apply := flag.Bool("apply", false, "commit the entire reviewed batch")
	production := flag.Bool("production", false, "use production operator configuration")
	flag.Parse()
	if flag.NArg() != 1 {
		return errors.New("usage: sales-import [--production] [--apply] REPORT.csv (default: offline validation)")
	}
	file, err := os.Open(flag.Arg(0))
	if err != nil {
		return errors.New("cannot open report")
	}
	defer file.Close()
	digest := sha256.New()
	report, err := readReport(io.TeeReader(file, digest))
	if err != nil {
		return err
	}
	fmt.Printf("Sales: %d, quantity: %d, total: %d RUB, channel: direct, comment: %s\n", len(report.items), report.quantity, report.amount, comment)
	if *production && fmt.Sprintf("%x", digest.Sum(nil)) != reviewedSHA256 {
		return errors.New("report differs from reviewed batch")
	}
	if !*apply {
		fmt.Println("Dry run. No database connection.")
		return nil
	}
	cfg, err := operatordb.Config(*production)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return errors.New("database connection failed")
	}
	defer conn.Close(ctx)
	created, err := postgres.ImportSales(ctx, conn, batchID, comment, report.items)
	switch {
	case errors.Is(err, postgres.ErrIdempotencyConflict):
		return errors.New("batch key already used for different data")
	case err != nil:
		return errors.New("import unconfirmed; check migration 00009 and retry with the same file")
	case !created:
		fmt.Println("Already imported. No changes.")
	default:
		fmt.Println("Imported.")
	}
	return nil
}
