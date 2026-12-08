package main

import (
	"encoding/json"
	"io"
	"net/http"
	"testing"
)

func TestSearchCommands(t *testing.T) {
	exit, out, stderr := invoke(t, func(w http.ResponseWriter, r *http.Request) {
		params := r.URL.Query()
		if r.Method != http.MethodGet || r.URL.Path != "/v1/workspaces/w1/search" ||
			params.Get("q") != "斷線 & backup?" || params.Get("limit") != "5" || params.Get("kind") != "file" {
			t.Errorf("unexpected search request: %s %s", r.Method, r.URL)
		}
		io.WriteString(w, `{"items":[],"semanticAvailable":false}`)
	}, "search", "run", "--query", "斷線 & backup?", "--limit", "5", "--kind", "file")
	if exit != 0 || stderr != "" || !json.Valid([]byte(out)) {
		t.Fatalf("exit=%d stdout=%s stderr=%s", exit, out, stderr)
	}

	const id = "file:object-id:version-id"
	exit, out, stderr = invoke(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/workspaces/w1/search/jobs/"+id+"/retry" ||
			r.Header.Get("Idempotency-Key") != "retry-index" {
			t.Errorf("unexpected retry request: %s %s", r.Method, r.URL)
		}
		body, err := io.ReadAll(r.Body)
		if err != nil || string(body) != "{}\n" {
			t.Errorf("retry body %q, err %v", body, err)
		}
		io.WriteString(w, `{"id":"file:object-id:version-id","state":"pending"}`)
	}, "search", "retry", "--id", id, "--key", "retry-index")
	if exit != 0 || stderr != "" || !json.Valid([]byte(out)) {
		t.Fatalf("exit=%d stdout=%s stderr=%s", exit, out, stderr)
	}
}
