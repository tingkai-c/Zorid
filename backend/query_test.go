package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestCreateDatabase(t *testing.T) {
	db := newTestDatabase(t)
	provisionToken := func(workspace, actor, role string) string {
		t.Helper()
		c, err := provision(context.Background(), db, workspace, actor, "user", role)
		if err != nil {
			t.Fatal(err)
		}
		return c.Token
	}
	writer := provisionToken("a", "owner", "writer")
	reader := provisionToken("a", "reader", "reader")
	outsider := provisionToken("b", "outsider", "writer")
	h := newAPI(db)
	call := func(method, path, body, token, key string, status int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, "/v1/workspaces/"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, res.Code, status, res.Body)
		}
		return res.Body.Bytes()
	}
	const payload = `{"title":"Tasks"}`
	call("POST", "a/databases", payload, "", "create", 401)
	call("POST", "a/databases", payload, reader, "create", 403)
	call("POST", "a/databases", payload, outsider, "create", 403)
	call("POST", "a/databases", payload, writer, "", 400)
	call("POST", "a/databases", `{"title":" "}`, writer, "bad-title", 400)

	// A failed receipt insert rolls back the backing collection and its saved view.
	if _, err := db.Exec("ALTER TABLE object_operations ADD CONSTRAINT fail_one_test_key CHECK (operation_key <> 'create')"); err != nil {
		t.Fatal(err)
	}
	call("POST", "a/databases", payload, writer, "create", 500)
	var count int
	if err := db.QueryRow("SELECT count(*) FROM objects").Scan(&count); err != nil || count != 0 {
		t.Fatalf("objects after failed create: count=%d, error=%v", count, err)
	}
	if _, err := db.Exec("ALTER TABLE object_operations DROP CONSTRAINT fail_one_test_key"); err != nil {
		t.Fatal(err)
	}

	created := call("POST", "a/databases", payload, writer, "create", 201)
	replayed := call("POST", "a/databases", payload, writer, "create", 201)
	var view, replay savedView
	if err := json.Unmarshal(created, &view); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(replayed, &replay); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(view, replay) || view.Kind != "view" || view.WorkspaceID != "a" || view.Title != "Tasks" ||
		view.Layout != "table" || view.Columns == nil || len(view.Columns) != 0 || view.Query.CollectionID == "" {
		t.Fatalf("invalid create or replay: %s, %s", created, replayed)
	}
	call("POST", "a/databases", `{"title":"Other"}`, writer, "create", 409)
	if err := db.QueryRow("SELECT count(*) FROM objects WHERE workspace_id='a'").Scan(&count); err != nil || count != 2 {
		t.Fatalf("objects after replay: count=%d, error=%v", count, err)
	}

	collectionPath := "/objects/" + view.Query.CollectionID
	var collection detailedObject
	if err := json.Unmarshal(call("GET", "a"+collectionPath, "", reader, "", 200), &collection); err != nil {
		t.Fatal(err)
	}
	if collection.Kind != "collection" || collection.Title != view.Title {
		t.Fatalf("invalid backing collection: %+v", collection)
	}
	viewPath := "/views/" + view.ID
	call("GET", "a"+viewPath, "", reader, "", 200)
	call("GET", "b"+viewPath, "", outsider, "", 404)
	call("GET", "b"+collectionPath, "", outsider, "", 404)
	call("POST", "a/objects", `{"title":"Unrelated page"}`, writer, "unrelated", 201)
	readRows := func() []detailedObject {
		t.Helper()
		var page objectPage
		if err := json.Unmarshal(call("POST", "a"+viewPath+"/run", `{}`, reader, "", 200), &page); err != nil {
			t.Fatal(err)
		}
		return page.Items
	}
	if rows := readRows(); len(rows) != 0 {
		t.Fatalf("new database should be empty, got %v", rows)
	}
	rowBody := fmt.Sprintf(`{"title":"New task","collections":[%q]}`, collection.ID)
	var row detailedObject
	if err := json.Unmarshal(call("POST", "a/objects", rowBody, writer, "row", 201), &row); err != nil {
		t.Fatal(err)
	}
	if rows := readRows(); len(rows) != 1 || rows[0].ID != row.ID {
		t.Fatalf("expected only the database row, got %v", rows)
	}
}

func newTestDatabase(t *testing.T) *sql.DB {
	t.Helper()
	dsn := zoridEnv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set ZORID_TEST_DATABASE_URL to run PostgreSQL integration tests")
	}
	admin, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close() })
	schema := fmt.Sprintf("zorid_test_%d", time.Now().UnixNano())
	if _, err = admin.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec("DROP SCHEMA " + schema + " CASCADE"); err != nil {
			t.Error(err)
		}
	})
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, err := sql.Open("postgres", u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := migrate(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	return db
}

func TestQueryAndSavedView(t *testing.T) {
	db := newTestDatabase(t)
	ctx := context.Background()
	writer, err := provision(ctx, db, "a", "user", "user", "writer")
	if err != nil {
		t.Fatal(err)
	}
	reader, err := provision(ctx, db, "a", "agent", "agent", "reader")
	if err != nil {
		t.Fatal(err)
	}
	_, err = provision(ctx, db, "b", "other", "user", "writer")
	if err != nil {
		t.Fatal(err)
	}
	h := newAPI(db)
	rowID := func(sql string, args ...any) string {
		t.Helper()
		var id string
		if err := db.QueryRow(sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	prop := func(ws, typ string, multi bool) string {
		return rowID("INSERT INTO property_definitions(workspace_id,name,value_type,multiple) VALUES($1,$2,$2,$3) RETURNING id", ws, typ, multi)
	}
	score, owners, foreign := prop("a", "number", false), prop("a", "reference", true), prop("b", "text", false)
	doc := func(title, kind string) string {
		return rowID("INSERT INTO objects(workspace_id,title,kind) VALUES('a',$1,$2) RETURNING id", title, kind)
	}
	person := doc("Lin", "document")
	group := doc("Tasks", "collection")
	empty := doc("Empty", "collection")
	var matched []string
	for i, num := range []int{2, 10, 2, 2, 2, 2} {
		id := rowID("INSERT INTO objects(workspace_id,title,properties) VALUES ('a',$1,jsonb_build_object($2::text,$3::integer)) RETURNING id", fmt.Sprint("Task ", i), score, num)
		if _, err := db.Exec("INSERT INTO object_references(workspace_id,object_id,property_id,target_id,position) VALUES('a',$1,$2,$3,0)", id, owners, person); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("INSERT INTO object_references(workspace_id,object_id,target_id,position) VALUES('a',$1,$2,0)", id, group); err != nil {
			t.Fatal(err)
		}
		matched = append(matched, id)
	}
	seq := 0
	call := func(method, path, body string, auth credential, want int) string {
		t.Helper()
		seq++
		req := httptest.NewRequest(method, "/v1/workspaces/a"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+auth.Token)
		if method == "PATCH" || (method == "POST" && path == "/views") {
			req.Header.Set("Idempotency-Key", fmt.Sprintf("q-%d", seq))
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("%s %s: %d wanted %d (%s)", method, path, rec.Code, want, rec.Body)
		}
		return rec.Body.String()
	}
	q := fmt.Sprintf(`{"collectionId":"%s","filters":[{"propertyId":"%s","op":"contains","value":"%s"},{"propertyId":"%s","op":"gte","value":2}],"sort":[{"propertyId":"%s","direction":"asc"}]}`, group, owners, person, score, score)
	viewInput := fmt.Sprintf(`{"title":"My tasks","query":%s,"layout":"table","columns":["%s","%s"]}`, q, owners, score)
	viewInputFields := strings.TrimSuffix(viewInput, "}")
	type viewMeta struct {
		ID      string
		Layout  string
		Columns []string
		Query   objectQuery
		GroupBy *string
		Version int64
	}
	var saved viewMeta
	createViewInput := viewInputFields + fmt.Sprintf(`,"groupBy":%q}`, score)
	if err := json.Unmarshal([]byte(call("POST", "/views", createViewInput, writer, 201)), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.ID == "" || saved.Layout != "table" || saved.Version != 1 ||
		!reflect.DeepEqual(saved.Columns, []string{owners, score}) || saved.GroupBy == nil || *saved.GroupBy != score {
		t.Fatalf("incorrect saved view: %+v", saved)
	}
	viewPath := "/views/" + saved.ID
	call("POST", "/views", viewInput, reader, 403)
	call("POST", "/views", viewInputFields+fmt.Sprintf(`,"groupBy":%q}`, foreign), writer, 400)
	call("PATCH", viewPath, viewInputFields+`,"version":2}`, writer, 409)
	call("PATCH", viewPath, viewInputFields+`,"version":1}`, writer, 200)
	if _, err := db.Exec("UPDATE property_definitions SET name='renamed' WHERE workspace_id='a' AND id=$1", score); err != nil {
		t.Fatal(err)
	}
	saved = viewMeta{}
	if err := json.Unmarshal([]byte(call("GET", viewPath, "", reader, 200)), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Version != 2 || saved.Query.Sort[0].PropertyID != score || saved.GroupBy == nil || *saved.GroupBy != score {
		t.Fatal("omitting groupBy or renaming the grouping field changed the saved configuration")
	}
	type pageResult struct {
		Items      []struct{ ID string }
		NextOffset *int
	}
	readPage := func(path, body string) pageResult {
		t.Helper()
		var page pageResult
		if err := json.Unmarshal([]byte(call("POST", path, body, reader, 200)), &page); err != nil {
			t.Fatal(err)
		}
		return page
	}
	var actual []string
	for page := 0; page < 3; page++ {
		opts := fmt.Sprintf(`{"limit":2,"offset":%d}`, 2*page)
		result := readPage("/views/"+saved.ID+"/run", opts)
		adHoc := readPage("/query", fmt.Sprintf(`{"query":%s,"limit":2,"offset":%d}`, q, 2*page))
		if !reflect.DeepEqual(result, adHoc) {
			t.Fatal("view result differs from ad hoc query")
		}
		for _, o := range result.Items {
			actual = append(actual, o.ID)
		}
		if page == 2 {
			if result.NextOffset != nil {
				t.Fatal("last page must end")
			}
		} else if result.NextOffset == nil || *result.NextOffset != (page+1)*2 {
			t.Fatal("incorrect nextOffset")
		}
	}
	seen := map[string]bool{}
	for _, id := range actual {
		seen[id] = true
	}
	if len(actual) != 6 || len(seen) != 6 || actual[5] != matched[1] {
		t.Fatalf("incorrect numeric order / pagination: %v", actual)
	}
	for i := 1; i < 5; i++ {
		if actual[i] < actual[i-1] {
			t.Fatal("equal sort values need ID tie break")
		}
	}
	if _, err := db.Exec("UPDATE objects SET properties='{}' WHERE id=$1", matched[0]); err != nil {
		t.Fatal(err)
	}
	if len(readPage("/views/"+saved.ID+"/run", "{}").Items) != 5 {
		t.Fatal("saved view must reflect current properties")
	}
	missingLast := readPage("/query", fmt.Sprintf(`{"query":{"collectionId":"%s","sort":[{"propertyId":"%s","direction":"desc"}]}}`, group, score))
	if len(missingLast.Items) != 6 || missingLast.Items[0].ID != matched[1] || missingLast.Items[5].ID != matched[0] {
		t.Fatal("descending sort must preserve missing values at end")
	}

	for _, bad := range []string{
		fmt.Sprintf(`{"collectionId":"%s","sort":[{"propertyId":"%s","direction":"asc"}]}`, empty, foreign),
		fmt.Sprintf(`{"collectionId":"%s","filters":[{"propertyId":"%s","op":"contains","value":2}]}`, empty, score),
		fmt.Sprintf(`{"filters":[{"propertyId":"%s","op":"gte","value":"3"}]}`, score),
		fmt.Sprintf(`{"sort":[{"propertyId":"%s","direction":"asc"}]}`, owners),
		fmt.Sprintf(`{"sort":[{"propertyId":"%s","direction":"asc; select true"}]}`, score),
	} {
		call("POST", "/query", `{"query":`+bad+"}", reader, 400)
	}
	if len(readPage("/query", fmt.Sprintf(`{"query":{"collectionId":"%s"}}`, empty)).Items) != 0 {
		t.Fatal("empty collection matched data")
	}
	call("POST", "/query", `{"query":{},"limit":101}`, reader, 400)
	call("POST", "/query", `{"query":{},"offset":-1}`, reader, 400)

	call("PATCH", viewPath, viewInputFields+`,"version":2,"groupBy":false}`, writer, 400)
	call("PATCH", viewPath, viewInputFields+fmt.Sprintf(`,"version":2,"groupBy":%q}`, foreign), writer, 400)
	call("PATCH", viewPath, viewInputFields+fmt.Sprintf(`,"version":2,"groupBy":%q}`, owners), writer, 200)
	var regrouped viewMeta
	if err := json.Unmarshal([]byte(call("GET", viewPath, "", reader, 200)), &regrouped); err != nil {
		t.Fatal(err)
	}
	if regrouped.GroupBy == nil || *regrouped.GroupBy != owners {
		t.Fatalf("groupBy update was not preserved: %+v", regrouped)
	}
	call("PATCH", viewPath, viewInputFields+`,"version":3,"groupBy":null}`, writer, 200)
	var cleared viewMeta
	if err := json.Unmarshal([]byte(call("GET", viewPath, "", reader, 200)), &cleared); err != nil {
		t.Fatal(err)
	}
	if cleared.GroupBy != nil {
		t.Fatalf("groupBy should be cleared: %+v", cleared)
	}
}
