// battery-import applies the reviewed one-off assortment outside Exchange.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"tireshop/internal/catalogdata"
	"tireshop/internal/catalogsource"
	"tireshop/internal/operatordb"
)

const (
	workbookHash = "ee004525e0da9ca976fe1ecef80b83f1d37841fabe6ccf41ed57487f8f12d87b"
	galleryHash  = "f63ee9726ea226d0943b9a9702cfa8c1b2a75b30d84bebb652838c5fafa54437"
)

type photo struct {
	SKU    string `json:"sku"`
	Path   string `json:"source_path"`
	Hash   string `json:"sha256"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

func product(row catalogsource.Row) (catalogsource.Product, error) {
	var p catalogsource.Product
	if len(row.Cells) != 11 {
		return p, errors.New("expected 11 fields")
	}
	var fields [11]string
	for i, c := range row.Cells {
		fields[i] = strings.TrimSpace(c.Value)
		if fields[i] == "" || c.Formula != "" || c.Type == "e" || c.Ref != fmt.Sprintf("%c%d", 'A'+i, row.Number) {
			return p, errors.New("invalid cell")
		}
	}
	sku, title, brand := fields[0], fields[1], fields[2]
	// The spreadsheet calls the brand «Модель». The model code follows it
	// in «Название», sometimes without a separating space.
	prefix := brand
	switch brand {
	case "TyumenBattery":
		prefix = "TyumenBat"
	case "TyumenMedved":
		prefix = "TyumenMed"
	}
	model, ok := strings.CutPrefix(title, prefix)
	model = strings.TrimSpace(model)
	if !ok || model == "" {
		return p, errors.New("invalid model")
	}
	capacity, err := strconv.Atoi(strings.TrimSuffix(fields[5], "А/ч"))
	if err != nil || capacity <= 0 {
		return p, errors.New("invalid capacity")
	}
	current, err := strconv.Atoi(strings.TrimSuffix(fields[6], "А"))
	if err != nil || current <= 0 {
		return p, errors.New("invalid starting current")
	}
	price, err := strconv.ParseInt(fields[10], 10, 64)
	if err != nil || price <= 1 || price > 1_000_000_000 {
		return p, errors.New("invalid or placeholder price")
	}
	d := catalogdata.Details{
		SKU: sku, Kind: catalogdata.KindBattery, UnitsPerSale: 1,
		Brand: brand, Model: model, Condition: fields[9],
		BatteryType: fields[3], Polarity: fields[4], CaseSize: fields[7], Country: fields[8],
		CapacityAh: &capacity, StartingCurrentA: &current,
	}
	if err := d.Validate(); err != nil {
		return p, err
	}
	return catalogsource.Product{
		ID: catalogsource.ProductID(sku), Name: "Аккумулятор " + brand + " " + model,
		Price: price, Stock: 1, Available: true, Details: d, Row: row,
	}, nil
}

func prepare(book catalogsource.Workbook, photos []photo) (catalogsource.Batch, []catalogsource.Media, error) {
	book.Source = filepath.Base(book.Source)
	batch := catalogsource.Batch{Hash: book.SHA256, Workbooks: []catalogsource.Workbook{book}}
	var media []catalogsource.Media
	if len(book.Sheets) != 1 || len(book.Sheets[0].Rows) < 2 {
		return batch, nil, errors.New("expected a product sheet")
	}
	sheet := book.Sheets[0]
	for _, row := range sheet.Rows[1:] {
		// The last styled cell in the source workbook is empty.
		if len(row.Cells) == 1 && row.Cells[0].Value == "" && row.Cells[0].Formula == "" {
			continue
		}
		p, err := product(row)
		if err != nil {
			return batch, nil, fmt.Errorf("row %d: %w", row.Number, err)
		}
		p.SourceFile, p.Sheet = book.Source, sheet.Name
		sku := p.Details.SKU
		if sku != fmt.Sprintf("AKB-%04d", len(batch.Products)+1) || len(photos) < 2 || photos[0].Hash == photos[1].Hash {
			return batch, nil, fmt.Errorf("unexpected SKU or invalid photo pair at row %d", row.Number)
		}
		for _, f := range photos[:2] {
			if f.SKU != sku || filepath.Dir(f.Path) != row.Cells[1].Value {
				return batch, nil, fmt.Errorf("invalid gallery for %s", sku)
			}
			media = append(media, catalogsource.Media{
				ProductID: p.ID, SourcePath: f.Path, SHA256: f.Hash, Width: f.Width, Height: f.Height,
				WebPPath: "/media/v4/" + sku + "/" + f.Hash + "/full.webp",
			})
		}
		photos = photos[2:]
		batch.Products = append(batch.Products, p)
	}
	if len(photos) != 0 {
		return batch, nil, errors.New("unassigned photos")
	}
	return batch, media, nil
}

func run() error {
	production := flag.Bool("production", false, "use operator configuration")
	apply := flag.Bool("apply", false, "commit the whole batch")
	flag.Parse()
	if flag.NArg() != 2 {
		return errors.New("usage: battery-import [--production] [--apply] WORKBOOK.xlsx gallery.json")
	}
	book, err := catalogsource.Read(flag.Arg(0))
	if err != nil || book.SHA256 != workbookHash {
		return errors.New("expected the reviewed v1.1 workbook")
	}
	raw, err := os.ReadFile(flag.Arg(1))
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(raw)) != galleryHash {
		return errors.New("expected the reviewed gallery.json")
	}
	var photos []photo
	if err = json.Unmarshal(raw, &photos); err != nil {
		return err
	}
	batch, media, err := prepare(book, photos)
	if err != nil {
		return err
	}
	var total int64
	for _, p := range batch.Products {
		total += p.Price
	}
	fmt.Printf("%d visible batteries, one each, %d RUB, %d photos\n", len(batch.Products), total, len(media))
	if !*apply {
		fmt.Println("Dry run. No database connection.")
		return nil
	}
	cfg, err := operatordb.Config(*production)
	if err != nil {
		return err
	}
	// Publish sends several statements per item over the operator's connection.
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return errors.New("database connection failed")
	}
	defer conn.Close(ctx)
	changed, err := catalogsource.Publish(ctx, conn, batch, media)
	if err != nil {
		return errors.New("import unconfirmed: check catalog migration 00016 and SKU conflicts before retrying the same batch")
	}
	if changed {
		fmt.Println("Imported.")
	} else {
		fmt.Println("Already imported. No changes.")
	}
	return nil
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
