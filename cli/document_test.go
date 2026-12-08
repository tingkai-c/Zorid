package main

import (
	"encoding/json"
	"io"
	"net/http"
	"testing"
)

func TestBlockCommands(t *testing.T) {
	exit, out, stderr := invoke(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/v1/workspaces/w1/objects/o1/document/blocks" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		io.WriteString(w, `{"id":"o1","sequence":0,"items":[]}`)
	}, "block", "list", "--object", "o1")
	if exit != 0 || stderr != "" || out != "{\"id\":\"o1\",\"items\":[],\"sequence\":0}\n" {
		t.Fatalf("list: exit=%d stdout=%s stderr=%s", exit, out, stderr)
	}

	const path = "/v1/workspaces/w1/objects/o1/document/blocks/b1"
	const response = `{"id":"o1","sequence":4,"block":{"id":"b1","type":"paragraph","text":"摘要"}}`
	exit, out, stderr = invoke(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != path || r.Header.Get("Authorization") != "Bearer secret-agent-token" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		io.WriteString(w, response)
	}, "block", "get", "--id", "o1", "--block", "b1")
	if exit != 0 || stderr != "" || !json.Valid([]byte(out)) {
		t.Fatalf("get: exit=%d stdout=%s stderr=%s", exit, out, stderr)
	}

	args := []string{"block", "edit", "--id", "o1", "--block", "b1", "--operation", "replace",
		"--expected-text", "", "--text", "摘要\n內容", "--key", "write-1"}
	exit, out, stderr = invoke(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != path || r.Header.Get("Idempotency-Key") != "write-1" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		body, err := io.ReadAll(r.Body)
		if err != nil || string(body) != "{\"expectedText\":\"\",\"operation\":\"replace\",\"text\":\"摘要\\n內容\"}\n" {
			t.Errorf("body = %s (err=%v)", body, err)
		}
		w.WriteHeader(http.StatusConflict)
		io.WriteString(w, `{"error":{"code":"block_conflict","message":"Block changed"}}`)
	}, args...)
	if exit != 1 || out != "" || stderr != "{\"error\":{\"code\":\"block_conflict\",\"message\":\"Block changed\"}}\n" {
		t.Fatalf("edit: exit=%d stdout=%s stderr=%s", exit, out, stderr)
	}
}
