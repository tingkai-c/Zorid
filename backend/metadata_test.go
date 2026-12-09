package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestPropertiesAndCollections(t *testing.T) {
	db := newTestDatabase(t)
	ctx := context.Background()
	a, err := provision(ctx, db, "college", "alice", "user", "writer")
	if err != nil {
		t.Fatal(err)
	}
	b, err := provision(ctx, db, "other", "bot", "agent", "writer")
	if err != nil {
		t.Fatal(err)
	}
	h := newAPI(db)
	seq := 0
	type doc = map[string]any
	request := func(c credential, method, path string, payload any, want int, retryKey ...string) doc {
		t.Helper()
		seq++
		body, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, "/v1/workspaces/"+c.WorkspaceID+path, strings.NewReader(string(body)))
		req.Header.Set("Authorization", "Bearer "+c.Token)
		key := fmt.Sprint(seq)
		if len(retryKey) > 0 {
			key = retryKey[0]
		}
		req.Header.Set("Idempotency-Key", key)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: got %d %s, expected %d", method, path, w.Code, w.Body, want)
		}
		var result doc
		if err = json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	field := func(name, typ string, many bool) string {
		t.Helper()
		return request(a, "POST", "/properties", doc{"name": name, "valueType": typ, "multiple": many}, 201)["id"].(string)
	}
	class := field("班級", "text", false)
	second := field("班級", "text", false)
	if class == second {
		t.Fatal("duplicate name reused property id")
	}
	date := field("日期", "date", false)
	owner := field("負責人", "reference", false)
	people := field("成員", "reference", true)
	tags := field("工作標籤", "text", true)
	objectID := func(c credential, title, kind string) string {
		t.Helper()
		return request(c, "POST", "/objects", doc{"title": title, "kind": kind}, 201)["id"].(string)
	}
	lin := objectID(a, "小林", "document")
	mei := objectID(a, "小美", "document")
	mates := objectID(a, "同學", "collection")
	partners := objectID(a, "專案夥伴", "collection")
	task := objectID(a, "交作業", "document")
	t.Run("create row with view defaults atomically", func(t *testing.T) {
		payload := doc{"title": "研究任務", "collections": []string{partners}, "properties": doc{class: "甲班"}}
		row := request(a, "POST", "/objects", payload, 201, "create-with-defaults")
		retry := request(a, "POST", "/objects", payload, 201, "create-with-defaults")
		if !reflect.DeepEqual(row, retry) || !reflect.DeepEqual(row["collections"], []any{partners}) ||
			row["properties"].(doc)[class] != "甲班" || row["propertyVersions"].(doc)[class] != float64(1) {
			t.Fatalf("unexpected initial row: %v", row)
		}
		request(a, "POST", "/objects", doc{"title": "invalid initial row", "collections": []string{mates}, "properties": doc{date: "invalid"}}, 400)
		var count int
		if err := db.QueryRow("SELECT count(*) FROM objects WHERE workspace_id=$1 AND title=$2", a.WorkspaceID, "invalid initial row").Scan(&count); err != nil || count != 0 {
			t.Fatalf("partial row after invalid defaults: count=%d err=%v", count, err)
		}
	})
	foreign := objectID(b, "privileged", "document")
	patch := func(id string, ver int, changes doc, want int) doc {
		t.Helper()
		changes["version"] = ver
		return request(a, "PATCH", "/objects/"+id, changes, want)
	}
	read := func(id string) doc { t.Helper(); return request(a, "GET", "/objects/"+id, nil, 200) }
	props := func(o doc) doc { return o["properties"].(map[string]any) }
	got := patch(lin, 1, doc{"properties": doc{class: "資工二甲", second: "二班"}}, 200)
	if len(got["collections"].([]any)) != 0 || props(got)[class] != "資工二甲" {
		t.Fatal(got)
	}
	request(a, "PATCH", "/properties/"+class, doc{"name": "目前班級", "version": 1}, 200)
	request(a, "PATCH", "/properties/"+class, doc{"name": "過期更名", "version": 1}, 409)
	fields := request(a, "GET", "/properties", nil, 200)["items"].([]any)
	found := false
	for _, f := range fields {
		x := f.(map[string]any)
		if x["id"] == class && x["name"] == "目前班級" {
			found = true
		}
	}
	if !found {
		t.Fatal("renamed property missing")
	}
	patch(mates, 1, doc{"columns": []string{second, class}}, 200)
	if !reflect.DeepEqual(read(mates)["columns"], []any{second, class}) {
		t.Fatal("lost column ordering")
	}
	memberPatch := doc{"version": 2, "collections": []string{mates, partners}}
	added := request(a, "PATCH", "/objects/"+lin, memberPatch, 200, "add-memberships")
	replayed := request(a, "PATCH", "/objects/"+lin, memberPatch, 200, "add-memberships")
	if !reflect.DeepEqual(added, replayed) || !reflect.DeepEqual(added["collections"], []any{mates, partners}) {
		t.Fatalf("unexpected membership replay: %v", replayed)
	}
	got = patch(lin, 3, doc{"collections": []string{partners}}, 200)
	if props(got)[class] != "資工二甲" || !reflect.DeepEqual(got["collections"], []any{partners}) {
		t.Fatal(got)
	}
	patch(lin, 4, doc{"collections": []string{mates, partners}}, 200)
	patch(lin, 5, doc{"collections": []string{partners, lin}}, 400)
	if !reflect.DeepEqual(read(lin)["collections"], []any{mates, partners}) {
		t.Fatal("failed collection update changed memberships")
	}
	taskVals := doc{date: "2028-02-29", owner: lin, people: []string{mei, lin}, tags: []string{"場地", "動線"}}
	got = patch(task, 1, doc{"properties": taskVals}, 200)
	if props(got)[owner] != lin || !reflect.DeepEqual(props(got)[people], []any{mei, lin}) {
		t.Fatal(got)
	}
	if saved := props(read(task))[tags]; !reflect.DeepEqual(saved, []any{"場地", "動線"}) {
		t.Fatalf("saved tags: %v", saved)
	}
	for _, bad := range []doc{{date: "2027-02-29"}, {owner: []string{lin, mei}}, {people: []string{mei, foreign}, date: "2028-03-01"}} {
		badResponse := patch(task, 2, doc{"properties": bad}, 400)
		if !strings.Contains(badResponse["error"].(map[string]any)["message"].(string), "Property ") {
			t.Fatal(badResponse)
		}
	}
	if !reflect.DeepEqual(read(task), got) {
		t.Fatal("invalid batch changed object")
	}
	patch(task, 2, doc{"properties": doc{people: []string{}, owner: nil}}, 200)
	current := props(read(task))
	if _, present := current[owner]; present || !reflect.DeepEqual(current[people], []any{}) {
		t.Fatal(current)
	}
}
