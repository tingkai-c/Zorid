package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestCommentThreads(t *testing.T) {
	db := newTestDatabase(t)
	ctx := context.Background()
	token := func(workspace, actor, role string) string {
		t.Helper()
		c, err := provision(ctx, db, workspace, actor, "user", role)
		if err != nil {
			t.Fatal(err)
		}
		return c.Token
	}
	author := token("workspace", "author", "writer")
	replier := token("workspace", "replier", "writer")
	reader := token("workspace", "reader", "reader")
	outsider := token("other", "outsider", "writer")
	createObject := func(workspace, kind string) string {
		t.Helper()
		var id string
		err := db.QueryRowContext(ctx, "INSERT INTO objects (workspace_id, title, kind) VALUES ($1, 'Title', $2) RETURNING id", workspace, kind).Scan(&id)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	h := newAPI(db)
	endpoint := func(workspace, object string) string {
		return "/v1/workspaces/" + workspace + "/objects/" + object + "/comment-threads"
	}
	call := func(method, path, body, token, key string, status int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		response := httptest.NewRecorder()
		h.ServeHTTP(response, req)
		if response.Code != status {
			t.Fatalf("%s %s: wanted %d, got %d: %s", method, path, status, response.Code, response.Body)
		}
		return response.Body.Bytes()
	}
	parseThread := func(response []byte) commentThread {
		t.Helper()
		var thread commentThread
		if err := json.Unmarshal(response, &thread); err != nil {
			t.Fatal(err)
		}
		return thread
	}
	id := createObject("workspace", "document")
	path := endpoint("workspace", id)
	otherPage := endpoint("workspace", createObject("workspace", "document"))
	if body := string(call("GET", path, "", reader, "", 200)); body != `{"threads":[]}` {
		t.Fatalf("expected empty list, got %s", body)
	}

	call("POST", path, `{"body":" "}`, author, "blank", 400)
	call("POST", path, `{"body":"hi","anchor":{"quote":"未完成"}}`, author, "invalid-anchor", 400)
	call("POST", path, `{"body":"hi"}`, reader, "reader", 403)
	call("GET", path, "", outsider, "", 403)
	call("GET", endpoint("other", id), "", outsider, "", 404)

	page := parseThread(call("POST", path, `{"body":"Whole page"}`, author, "page", 201))
	if page.Anchor != nil || len(page.Comments) != 1 || page.Comments[0].AuthorID != "author" {
		t.Fatalf("unexpected page thread: %+v", page)
	}
	input := `{"body":" 選取文字 ","anchor":{"start":"start","end":"end","quote":"測試"}}`
	call("POST", endpoint("workspace", createObject("workspace", "file")), input, author, "file-anchor", 400)
	for _, kind := range []string{"collection", "view"} {
		call("POST", endpoint("workspace", createObject("workspace", kind)), input, author, kind+"-anchor", 201)
	}
	selectionResponse := call("POST", path, input, author, "selection", 201)
	selection := parseThread(selectionResponse)
	if selection.Anchor == nil || *selection.Anchor != (commentAnchor{Start: "start", End: "end", Quote: "測試"}) ||
		len(selection.Comments) != 1 || selection.Comments[0].Body != "選取文字" || selection.Comments[0].CreatedAt.IsZero() {
		t.Fatalf("unexpected selection thread: %+v", selection)
	}
	if retry := parseThread(call("POST", path, input, author, "selection", 201)); !reflect.DeepEqual(retry, selection) {
		t.Fatalf("create retry returned a different response: %+v", retry)
	}
	call("POST", path, `{"body":"changed"}`, author, "selection", 409)

	replies := "/" + selection.ID + "/replies"
	call("POST", otherPage+replies, `{"body":"wrong page"}`, replier, "wrong-page", 404)
	reply := parseThread(call("POST", path+replies, `{"body":"reply"}`, replier, "reply", 201))
	retry := parseThread(call("POST", path+replies, `{"body":"reply"}`, replier, "reply", 201))
	if reply.ID != selection.ID || len(reply.Comments) != 2 || len(retry.Comments) != 2 ||
		reply.Comments[1].ID != retry.Comments[1].ID || reply.Comments[1].AuthorID != "replier" {
		t.Fatalf("unexpected reply: %+v, retry: %+v", reply, retry)
	}

	h = newAPI(db)
	response := call("GET", path, "", reader, "", 200)
	var result struct{ Threads []commentThread }
	if err := json.Unmarshal(response, &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Threads) != 2 || result.Threads[0].ID != page.ID || result.Threads[1].ID != selection.ID ||
		len(result.Threads[1].Comments) != 2 || result.Threads[1].Comments[1].ID != reply.Comments[1].ID {
		t.Fatalf("unexpected persisted threads: %s", response)
	}
}
