//go:build integration

package postgres

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"regexp"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/requests"
)

var adminPool, catalogPool, requestsPool *pgxpool.Pool

func TestMain(m *testing.M) {
	db := os.Getenv("TIRESHOP_TEST_DB")
	if !regexp.MustCompile(`^tireshop_test_[a-f0-9]{16}$`).MatchString(db) ||
		os.Getenv("PGDATABASE") != db || os.Getenv("PGHOST") != "postgres" || os.Getenv("PGPORT") != "5432" {
		fmt.Fprintln(os.Stderr, "Use mise run test:integration; an isolated local test DB is required.")
		os.Exit(1)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pools := []**pgxpool.Pool{&adminPool, &catalogPool, &requestsPool}
	roles := []string{"", db + "_catalog", db + "_requests"}
	for i, role := range roles {
		config, err := pgxpool.ParseConfig("")
		if err != nil {
			fmt.Fprintln(os.Stderr, "Test database configuration failed.")
			os.Exit(1)
		}
		config.MaxConns = 8
		if role != "" {
			config.ConnConfig.RuntimeParams["role"] = role
		}
		pool, err := pgxpool.NewWithConfig(ctx, config)
		if err == nil {
			err = pool.Ping(ctx)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "Test database connection/role failed.")
			os.Exit(1)
		}
		*pools[i] = pool
	}
	code := m.Run()
	requestsPool.Close()
	catalogPool.Close()
	adminPool.Close()
	os.Exit(code)
}

func newUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func testContext(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	return ctx
}

func execSQL(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(testContext(t), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func fixture(t *testing.T) Submission {
	t.Helper()
	ids := []string{newUUID(), newUUID()}
	for i, id := range ids {
		execSQL(t, catalogPool, `INSERT INTO catalog.products (product_id, name, unit_price_rub)
			VALUES ($1::uuid, $2, $3)`, id, fmt.Sprintf("Synthetic product %d", i), (i+1)*1000)
	}
	return Submission{CustomerName: "Synthetic Buyer", Phone: "+79000000000", Comment: "Test only",
		Items: []requests.RequestedItem{{ProductID: ids[0], Quantity: 2, ExpectedUnitPriceRub: 1000},
			{ProductID: ids[1], Quantity: 3, ExpectedUnitPriceRub: 2000}}}
}

func count(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := adminPool.QueryRow(testContext(t), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestCreateSnapshotAndReplay(t *testing.T) {
	ctx := testContext(t)
	input, key := fixture(t), newUUID()
	store := New(requestsPool)
	result, err := store.Create(ctx, key, input)
	if err != nil || result.Code != "created" || result.RequestID == "" {
		t.Fatalf("result=%+v, err=%v", result, err)
	}
	var total int64
	var status string
	if err := adminPool.QueryRow(ctx, `SELECT total_rub, status FROM requests.requests
		WHERE request_id=$1::uuid`, result.RequestID).Scan(&total, &status); err != nil {
		t.Fatal(err)
	}
	if total != 8000 || status != "created" || count(t, `SELECT count(*) FROM requests.request_items WHERE request_id=$1::uuid`, result.RequestID) != 2 {
		t.Fatal("request and items were not stored correctly")
	}
	execSQL(t, catalogPool, `UPDATE catalog.products SET name='Changed', unit_price_rub=9999 WHERE product_id=$1::uuid`, input.Items[0].ProductID)
	execSQL(t, catalogPool, `DELETE FROM catalog.products WHERE product_id=$1::uuid`, input.Items[1].ProductID)
	var name string
	var price int64
	if err := adminPool.QueryRow(ctx, `SELECT name, unit_price_rub FROM requests.request_items
		WHERE request_id=$1::uuid AND product_id=$2::uuid`, result.RequestID, input.Items[0].ProductID).Scan(&name, &price); err != nil {
		t.Fatal(err)
	}
	if name != "Synthetic product 0" || price != 1000 {
		t.Fatal("catalog update changed history")
	}
	// Simulate a lost response: retry after unrelated catalog changes/deletion.
	input.Items[0], input.Items[1] = input.Items[1], input.Items[0]
	replayed, err := store.Create(ctx, key, input)
	if err != nil || replayed.RequestID != result.RequestID || replayed.Code != "created" {
		t.Fatalf("replay=%+v, err=%v", replayed, err)
	}
	if count(t, `SELECT count(*) FROM requests.notification_events WHERE kind='request' AND subject=$1`, result.RequestID) != 1 {
		t.Fatal("expected exactly one notification after replay")
	}
	input.CustomerName = "Different Buyer"
	if _, err := store.Create(ctx, key, input); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("different body: %v", err)
	}
}

func TestConcurrentSameKey(t *testing.T) {
	ctx := testContext(t)
	input, key := fixture(t), newUUID()
	store := New(requestsPool)
	const clients = 16
	results := make([]Result, clients)
	errs := make([]error, clients)
	start := make(chan struct{})
	var group sync.WaitGroup
	for i := range clients {
		group.Go(func() {
			<-start
			results[i], errs[i] = store.Create(ctx, key, input)
		})
	}
	close(start)
	group.Wait()
	for i := range clients {
		if errs[i] != nil || results[i].Code != "created" || results[i].RequestID != results[0].RequestID {
			t.Fatalf("client %d: result=%+v, err=%v", i, results[i], errs[i])
		}
	}
	if count(t, `SELECT count(*) FROM requests.requests WHERE request_id=$1::uuid`, results[0].RequestID) != 1 ||
		count(t, `SELECT count(*) FROM requests.request_items WHERE request_id=$1::uuid`, results[0].RequestID) != 2 ||
		count(t, `SELECT count(*) FROM requests.request_items WHERE product_id=$1::uuid`, input.Items[0].ProductID) != 1 {
		t.Fatal("concurrent retry created duplicates")
	}
}

func TestConcurrentDifferentBodiesAndIndependentKeys(t *testing.T) {
	ctx := testContext(t)
	input, key := fixture(t), newUUID()
	other := input
	other.Comment = "Different intent"
	store := New(requestsPool)
	start := make(chan struct{})
	errs := make(chan error, 2)
	for _, body := range []Submission{input, other} {
		go func() {
			<-start
			_, err := store.Create(ctx, key, body)
			errs <- err
		}()
	}
	close(start)
	var success, conflicts int
	for range 2 {
		switch err := <-errs; {
		case err == nil:
			success++
		case errors.Is(err, ErrIdempotencyConflict):
			conflicts++
		default:
			t.Fatal(err)
		}
	}
	if success != 1 || conflicts != 1 {
		t.Fatalf("success=%d conflicts=%d", success, conflicts)
	}
	first, err := store.Create(ctx, newUUID(), input)
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.Create(ctx, newUUID(), input)
	if err != nil || first.RequestID == second.RequestID {
		t.Fatal("independent keys must create independent requests")
	}
}

func TestBusinessConflictsAreStoredWithoutRequest(t *testing.T) {
	ctx := testContext(t)
	store := New(requestsPool)
	input, key := fixture(t), newUUID()
	input.Items[0].ExpectedUnitPriceRub = 900
	result, err := store.Create(ctx, key, input)
	if err != nil || result.Code != "price_changed" || result.Quote == nil || result.Quote.TotalRub != 8000 {
		t.Fatalf("price result=%+v, err=%v", result, err)
	}
	if count(t, `SELECT count(*) FROM requests.request_submissions WHERE idempotency_key=$1::uuid AND request_id IS NULL AND response IS NOT NULL`, key) != 1 {
		t.Fatal("price conflict was not persisted without a request")
	}
	execSQL(t, catalogPool, `UPDATE catalog.products SET unit_price_rub=1100 WHERE product_id=$1::uuid`, input.Items[0].ProductID)
	replay, err := store.Create(ctx, key, input)
	if err != nil || replay.Quote == nil || replay.Quote.TotalRub != 8000 {
		t.Fatal("price conflict replay did not preserve original quote")
	}
	input.Items[0].ExpectedUnitPriceRub = 1100
	confirmed, err := store.Create(ctx, newUUID(), input)
	if err != nil || confirmed.Code != "created" {
		t.Fatalf("confirmed=%+v, err=%v", confirmed, err)
	}
	execSQL(t, catalogPool, `UPDATE catalog.products SET is_available=false WHERE product_id=$1::uuid`, input.Items[0].ProductID)
	unavailable, err := store.Create(ctx, newUUID(), input)
	if err != nil || unavailable.Code != "product_unavailable" {
		t.Fatalf("unavailable=%+v, err=%v", unavailable, err)
	}
	input.Items[0].ProductID = newUUID()
	missing, err := store.Create(ctx, newUUID(), input)
	if err != nil || missing.Code != "invalid_items" {
		t.Fatalf("missing=%+v, err=%v", missing, err)
	}
}

func TestFailureRollsBackHeaderItemsAndKey(t *testing.T) {
	ctx := testContext(t)
	input, key := fixture(t), newUUID()
	// Fail on the second (sorted) item, after the header and first item were written.
	normalized, _, err := normalize(input)
	if err != nil {
		t.Fatal(err)
	}
	badID := normalized.Items[1].ProductID
	execSQL(t, adminPool, `CREATE FUNCTION requests.test_fail_item() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN RAISE EXCEPTION 'synthetic item failure'; END $$`)
	execSQL(t, adminPool, fmt.Sprintf(`CREATE TRIGGER test_fail BEFORE INSERT ON requests.request_items
		FOR EACH ROW WHEN (NEW.product_id = '%s'::uuid) EXECUTE FUNCTION requests.test_fail_item()`, badID))
	defer execSQL(t, adminPool, `DROP TRIGGER IF EXISTS test_fail ON requests.request_items; DROP FUNCTION requests.test_fail_item()`)
	beforeHeaders := count(t, `SELECT count(*) FROM requests.requests`)
	beforeItems := count(t, `SELECT count(*) FROM requests.request_items`)
	store := New(requestsPool)
	if _, err := store.Create(ctx, key, input); err == nil {
		t.Fatal("expected injected failure")
	}
	if count(t, `SELECT count(*) FROM requests.requests`) != beforeHeaders ||
		count(t, `SELECT count(*) FROM requests.request_items`) != beforeItems ||
		count(t, `SELECT count(*) FROM requests.request_submissions WHERE idempotency_key=$1::uuid`, key) != 0 {
		t.Fatal("partial request or key survived rollback")
	}
	execSQL(t, adminPool, `DROP TRIGGER test_fail ON requests.request_items`)
	result, err := store.Create(ctx, key, input)
	if err != nil || result.Code != "created" {
		t.Fatalf("retry after rollback: result=%+v, err=%v", result, err)
	}
}

func TestNotificationRollsBackWithSubmission(t *testing.T) {
	ctx := testContext(t)
	input, key := fixture(t), newUUID()
	before := count(t, `SELECT count(*) FROM requests.notification_events`)
	// Fail the last write after the event has been recorded.
	execSQL(t, adminPool, `CREATE FUNCTION requests.test_submission_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic submission failure'; END $$;
        CREATE TRIGGER fail_submission BEFORE UPDATE ON requests.request_submissions
        FOR EACH ROW EXECUTE FUNCTION requests.test_submission_failure()`)
	defer execSQL(t, adminPool, `DROP TRIGGER fail_submission ON requests.request_submissions; DROP FUNCTION requests.test_submission_failure()`)
	if _, err := New(requestsPool).Create(ctx, key, input); err == nil {
		t.Fatal("expected injected failure")
	}
	if count(t, `SELECT count(*) FROM requests.notification_events`) != before {
		t.Fatal("notification survived a failed submission")
	}
}

func TestRuntimePrivileges(t *testing.T) {
	ctx := testContext(t)
	input := fixture(t)
	for _, sql := range []string{
		`SELECT * FROM catalog.products`,
		`UPDATE catalog.products SET name='illegal'`,
		`UPDATE catalog.request_products_v1 SET name='illegal'`,
		`CREATE TABLE requests.illegal (id int)`,
		`CREATE TABLE catalog.illegal (id int)`,
		`CREATE TABLE public.illegal (id int)`,
		`SELECT * FROM requests.goose_db_version`,
	} {
		_, err := requestsPool.Exec(ctx, sql)
		var pgerr *pgconn.PgError
		if !errors.As(err, &pgerr) || pgerr.Code != "42501" {
			t.Fatalf("expected permission denied for %s, got %v", sql, err)
		}
	}
	if _, err := catalogPool.Exec(ctx, `SELECT * FROM requests.requests`); err == nil {
		t.Fatal("catalog can access requests")
	}
	var n int
	if err := requestsPool.QueryRow(ctx, `SELECT count(*) FROM catalog.request_products_v1 WHERE product_id=$1::uuid`, input.Items[0].ProductID).Scan(&n); err != nil || n != 1 {
		t.Fatalf("read contract unavailable: %v", err)
	}
}

func TestCancelledContextDoesNotClaimKey(t *testing.T) {
	input, key := fixture(t), newUUID()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := New(requestsPool).Create(ctx, key, input); err == nil {
		t.Fatal("cancelled context unexpectedly succeeded")
	}
	if count(t, `SELECT count(*) FROM requests.request_submissions WHERE idempotency_key=$1::uuid`, key) != 0 {
		t.Fatal("cancelled operation left a key")
	}
}

func TestInvalidInputDoesNotWriteAndConnectionFailureIsNotSuccess(t *testing.T) {
	ctx := testContext(t)
	input := fixture(t)
	before := count(t, `SELECT count(*) FROM requests.request_submissions`)
	if _, err := New(requestsPool).Create(ctx, "not-a-uuid", input); !errors.Is(err, ErrInvalidSubmission) {
		t.Fatalf("invalid key: %v", err)
	}
	invalid := input
	invalid.Phone = "not a phone"
	if _, err := New(requestsPool).Create(ctx, newUUID(), invalid); !errors.Is(err, ErrInvalidSubmission) {
		t.Fatalf("invalid contacts: %v", err)
	}
	if count(t, `SELECT count(*) FROM requests.request_submissions`) != before {
		t.Fatal("validation failure wrote a submission key")
	}
	config := requestsPool.Config()
	// A separate closed pool models failure to acquire a usable DB connection
	// without stopping PostgreSQL or disturbing other local services.
	unavailable, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	unavailable.Close()
	result, err := New(unavailable).Create(ctx, newUUID(), input)
	if err == nil || result.Code != "" || result.RequestID != "" {
		t.Fatalf("connection failure looked successful: %+v, %v", result, err)
	}
}

func TestRoleAndMigrationOwnership(t *testing.T) {
	ctx := testContext(t)
	var current string
	if err := requestsPool.QueryRow(ctx, "SELECT current_user").Scan(&current); err != nil || current != os.Getenv("TIRESHOP_TEST_DB")+"_requests" {
		t.Fatalf("wrong effective role: %q, %v", current, err)
	}
	for _, table := range []string{"catalog.products", "requests.requests", "requests.request_items", "requests.request_submissions"} {
		var owner string
		if err := adminPool.QueryRow(ctx, `SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid=$1::regclass`, table).Scan(&owner); err != nil || owner != os.Getenv("TIRESHOP_TEST_DB")+"_migrator" {
			t.Fatalf("wrong migration owner for %s: %q, %v", table, owner, err)
		}
	}
	// The runtime role cannot assume the migrator through inheritance. Tests use
	// SET ROLE from the local admin login only to exercise its effective SQL grants.
	var super, createDB, createRole bool
	if err := requestsPool.QueryRow(ctx, `SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname=current_user`).Scan(&super, &createDB, &createRole); err != nil || super || createDB || createRole {
		t.Fatalf("runtime role is privileged: %v", err)
	}
}

func TestSaleStockAndReplay(t *testing.T) {
	ctx := testContext(t)
	store := New(requestsPool)
	input := fixture(t)
	sale := Sale{Key: newUUID(), Channel: "drom"}
	for _, line := range input.Items {
		execSQL(t, catalogPool, `UPDATE catalog.products SET stock=2 WHERE product_id=$1`, line.ProductID)
		sale.Items = append(sale.Items, SaleItem{line.ProductID, line.Quantity, 750})
	}
	stock := func(i int) int {
		return count(t, `SELECT stock FROM catalog.products WHERE product_id=$1`, input.Items[i].ProductID)
	}
	if _, err := store.Sell(ctx, "staff", sale); !errors.Is(err, ErrStock) || stock(0) != 2 || stock(1) != 2 {
		t.Fatalf("partial sale: %v", err)
	}
	sale.Items[1].Quantity = 1
	first, err := store.Sell(ctx, "staff", sale)
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.Sell(ctx, "staff", sale)
	if err != nil || second.RequestID != first.RequestID || stock(0) != 0 || stock(1) != 1 {
		t.Fatalf("replay: %v", err)
	}
	sale.Items[1].UnitPriceRub++
	if _, err := store.Sell(ctx, "staff", sale); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("different body: %v", err)
	}
	detail, err := store.AdminGet(ctx, first.RequestID)
	r := detail.Request
	if err != nil || r.SoldAt == nil || r.Channel != "drom" || r.Seller != "staff" || r.TotalRub != 2250 || r.Status != requests.Delivered || len(r.Items) != 2 {
		t.Fatalf("sale: %+v %v", r, err)
	}
	if count(t, `SELECT unit_price_rub FROM catalog.products WHERE product_id=$1`, input.Items[0].ProductID) != 1000 {
		t.Fatal("catalog price changed")
	}
	cancelled, err := store.AdminEdit(ctx, r.ID, "staff", AdminEdit{Version: r.Version, Status: requests.Cancelled, Comment: "Correction"})
	if err != nil || cancelled.SoldAt == nil || !cancelled.SoldAt.Equal(*r.SoldAt) || stock(0) != 0 || stock(1) != 1 {
		t.Fatalf("cancellation: %v", err)
	}
}

func TestDailySales(t *testing.T) {
	ctx := testContext(t)
	product := newUUID()
	defer execSQL(t, adminPool, `WITH removed AS (DELETE FROM requests.request_items WHERE product_id=$1 RETURNING request_id) DELETE FROM requests.requests WHERE request_id IN (SELECT request_id FROM removed)`, product)
	execSQL(t, adminPool, `WITH inserted AS (
 INSERT INTO requests.requests (channel,seller,created_at,sold_at,status,total_rub)
 SELECT 'other','tester','2026-12-01', '2026-12-11 16:00:00+00'::timestamptz - CASE WHEN n=53 THEN interval '1 second' ELSE interval '0' END,
 CASE WHEN n=52 THEN 'cancelled' ELSE 'delivered' END,300
 FROM generate_series(1,53) n RETURNING request_id)
 INSERT INTO requests.request_items(request_id,product_id,name,quantity,unit_price_rub,total_rub)
 SELECT request_id,$1,'Example',3,100,300 FROM inserted`, product)
	store := New(requestsPool)
	for _, offset := range []int{0, 50} {
		page, err := store.AdminList(ctx, offset, nil, "other", nil)
		if err != nil {
			t.Fatal(err)
		}
		if page.Items[0].Day != "2026-12-12" || page.Daily["2026-12-12"] != (DayTotal{"153", "15300"}) {
			t.Fatalf("offset %d: %v", offset, page.Daily)
		}
		if offset == 50 && page.Daily["2026-12-11"] != (DayTotal{"3", "300"}) {
			t.Fatal(page.Daily)
		}
	}
	p, _ := ParsePeriod("2026-12-12", "2026-12-12")
	groups, err := store.Finance(ctx, p)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, g := range groups {
		if g.Channel == "other" && g.Amount == "15300" && g.Sales == 51 && g.Quantity == 153 {
			found = true
		}
	}
	if !found {
		t.Fatal(groups)
	}
	filtered, err := store.AdminList(ctx, 50, []string{"delivered"}, "other", &p)
	if err != nil || len(filtered.Items) != 1 {
		t.Fatal("period", filtered, err)
	}
	page, err := store.AdminList(ctx, 0, []string{"cancelled"}, "other", nil)
	if err != nil || len(page.Daily) != 0 || len(page.Items) != 1 {
		t.Fatalf("cancelled: %v %v", page.Daily, err)
	}
}
