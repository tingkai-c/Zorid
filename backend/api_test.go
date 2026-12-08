package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// Run against an isolated schema in a disposable Postgres database.
func TestWorkspaceObjectLifecycle(t *testing.T) {
	dsn := os.Getenv("KLAC_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set KLAC_TEST_DATABASE_URL to run PostgreSQL integration tests")
	}
	ctx := context.Background()
	admin, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	schema := fmt.Sprintf("klac_test_%d", time.Now().UnixNano())
	if _, err = admin.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := admin.Exec("DROP SCHEMA " + schema + " CASCADE"); err != nil {
			t.Error(err)
		}
	}()
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	openDB := func() *sql.DB {
		t.Helper()
		db, err := sql.Open("postgres", u.String())
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := openDB()
	defer func() { db.Close() }()
	if err = migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	provisionOne := func(workspace, actor, kind, role string) string {
		t.Helper()
		c, err := provision(ctx, db, workspace, actor, kind, role)
		if err != nil {
			t.Fatal(err)
		}
		return c.Token
	}
	user := provisionOne("a", "alice", "user", "writer")
	writer := provisionOne("a", "bot", "agent", "writer")
	reader := provisionOne("a", "viewer", "agent", "reader")
	outsider := provisionOne("b", "external", "agent", "writer")
	// Reopen a new pool and run migrations as another application start would.
	db.Close()
	db = openDB()
	if err = migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	h := newAPI(db)
	path := "/v1/workspaces/a/objects"
	call := func(method, path, body, token, key string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	expect := func(r *httptest.ResponseRecorder, status int) {
		t.Helper()
		if r.Code != status {
			t.Fatalf("wanted %d, got %d: %s", status, r.Code, r.Body)
		}
	}
	expectCode := func(r *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		expect(r, status)
		var result struct{ Error struct{ Code string } }
		if err := json.Unmarshal(r.Body.Bytes(), &result); err != nil || result.Error.Code != code {
			t.Fatalf("expected %s: %s", code, r.Body)
		}
	}
	result := func(r *httptest.ResponseRecorder) object {
		t.Helper()
		var o object
		if err := json.Unmarshal(r.Body.Bytes(), &o); err != nil {
			t.Fatal(err)
		}
		return o
	}
	expectCode(call("POST", path, `{"title":"x"}`, "invalid", "k"), 401, "unauthorized")
	expectCode(call("POST", path, `{"title":" "}`, user, "bad"), 400, "invalid_title")
	expectCode(call("POST", path, `{"title":"x"}`, user, ""), 400, "invalid_idempotency_key")
	expectCode(call("POST", path, `{"title":"x"}{}`, user, "bad"), 400, "invalid_request")
	// Concurrent delivery of an identical create must yield one durable object.
	responses := [2]*httptest.ResponseRecorder{}
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range responses {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			responses[i] = call("POST", path, `{"title":"小林"}`, user, "create-person")
		}()
	}
	close(start)
	wg.Wait()
	expect(responses[0], 201)
	expect(responses[1], 201)
	o := result(responses[0])
	if result(responses[1]) != o || o.WorkspaceID != "a" || o.Title != "小林" || o.Version != 1 || o.ID == "" {
		t.Fatal("inconsistent create responses")
	}
	resource := path + "/" + o.ID
	expectCode(call("POST", path, `{"title":"different"}`, user, "create-person"), 409, "idempotency_conflict")
	expect(call("GET", resource, "", reader, ""), 200)
	expectCode(call("PATCH", resource, `{"title":"x","version":1}`, reader, "readonly"), 403, "forbidden")
	expectCode(call("GET", resource, "", outsider, ""), 403, "forbidden")
	otherPath := strings.Replace(resource, "/a/", "/b/", 1)
	expectCode(call("GET", otherPath, "", outsider, ""), 404, "not_found")
	expectCode(call("PATCH", otherPath, `{"title":"x","version":1}`, outsider, "denied"), 404, "not_found")
	patch := `{"title":"小林同學","version":1}`
	change := call("PATCH", resource, patch, writer, "update")
	expect(change, 200)
	if r := result(change); r.Version != 2 || r.Title != "小林同學" {
		t.Fatalf("unexpected update: %+v", r)
	}
	expectCode(call("PATCH", resource, patch, user, "stale"), 409, "version_conflict")
	expectCode(call("PATCH", resource, `{"title":"bad","version":2}`, writer, "update"), 409, "idempotency_conflict")
	db.Close()
	db = openDB()
	h = newAPI(db)
	if r := result(call("GET", resource, "", user, "")); r != result(change) {
		t.Fatal("fresh service did not see committed version")
	}
	// After a lost response, replay the exact committed receipt even after a later change.
	if r := result(call("POST", path, `{"title":"小林"}`, user, "create-person")); r != o {
		t.Fatal("incorrect replay of create")
	}
	if r := result(call("PATCH", resource, patch, writer, "update")); r != result(change) {
		t.Fatal("incorrect replay of update")
	}
	expect(call("POST", path, `{"title":"bot output"}`, writer, "create-person"), 201)
	var n int
	if err = db.QueryRow("SELECT count(*) FROM objects").Scan(&n); err != nil || n != 2 {
		t.Fatalf("objects=%d error=%v", n, err)
	}
	if err = db.QueryRow(`SELECT count(*) FROM object_operations WHERE workspace_id='a' AND ((actor_id='alice' AND action='create') OR (actor_id='bot' AND action IN ('create','update')))`).Scan(&n); err != nil || n != 3 {
		t.Fatalf("receipts=%d error=%v", n, err)
	}
	// An audit write failure must roll the Object write back as well.
	if _, err = db.Exec("ALTER TABLE object_operations ADD CONSTRAINT fail_one_test_key CHECK (operation_key <> 'injected-failure')"); err != nil {
		t.Fatal(err)
	}
	expectCode(call("POST", path, `{"title":"uncommitted"}`, user, "injected-failure"), 500, "internal_error")
	if err = db.QueryRow("SELECT count(*) FROM objects WHERE title='uncommitted'").Scan(&n); err != nil || n != 0 {
		t.Fatalf("uncommitted objects=%d error=%v", n, err)
	}
	if _, err = db.Exec("ALTER TABLE object_operations DROP CONSTRAINT fail_one_test_key"); err != nil {
		t.Fatal(err)
	}
	expect(call("POST", path, `{"title":"uncommitted"}`, user, "injected-failure"), 201)

}
