package main

import (
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestWorkspaceDataCommands(t *testing.T) {
	for _, tc := range []struct {
		cmd, method, path, body string
		args                    []string
		nextPage                bool
	}{
		{"property list", "GET", "properties", "", nil, true},
		{"property create", "POST", "properties", `{"name":"班級","valueType":"reference","multiple":true}`, []string{"--name", "班級", "--type", "reference", "--multiple", "--key", "k"}, false},
		{"property rename", "PATCH", "properties/p", `{"name":"學期班級","version":2}`, []string{"--id", "p", "--name", "學期班級", "--version", "2", "--key", "k"}, false},
		{"object create", "POST", "objects", `{"title":"同學","kind":"collection"}`, []string{"--title", "同學", "--kind", "collection", "--key", "k"}, false},
		{"object update", "PATCH", "objects/o", `{"version":1,"properties":{"p":"班級","toClear":null},"collections":["c1","c2"]}`, []string{"--id", "o", "--version", "1", "--properties", `{"p":"班級","toClear":null}`, "--collections", `["c1","c2"]`, "--key", "k"}, false},
		{"object update", "PATCH", "objects/c", `{"version":2,"columns":[]}`, []string{"--id", "c", "--version", "2", "--columns", "[]", "--key", "k"}, false},
		{"query run", "POST", "query", `{"query":{"collectionId":"c"},"offset":2,"limit":2}`, []string{"--json", `{"collectionId":"c"}`, "--offset", "2", "--limit", "2"}, true},
		{"view create", "POST", "views", `{"title":"任務","query":{},"layout":"table","columns":["p"]}`, []string{"--title", "任務", "--query", "{}", "--layout", "table", "--columns", `["p"]`, "--key", "k"}, false},
		{"view get", "GET", "views/v", "", []string{"--id", "v"}, false},
		{"view run", "POST", "views/v/run", `{"limit":3}`, []string{"--id", "v", "--limit", "3"}, true},
		{"view update", "PATCH", "views/v", `{"title":"新標題","query":{},"version":2}`, []string{"--id", "v", "--title", "新標題", "--query", "{}", "--version", "2", "--key", "k"}, false},
	} {
		t.Run(tc.cmd, func(t *testing.T) {
			exit, out, stderr := invoke(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != tc.method || r.URL.Path != "/v1/workspaces/w1/"+tc.path {
					t.Errorf("unexpected route: %s %s", r.Method, r.URL.Path)
				}
				b, err := io.ReadAll(r.Body)
				if err != nil {
					t.Fatal(err)
				}
				if tc.body == "" {
					if len(b) != 0 {
						t.Errorf("unexpected body %s", b)
					}
				} else {
					var got, want any
					if json.Unmarshal(b, &got) != nil || json.Unmarshal([]byte(tc.body), &want) != nil || !reflect.DeepEqual(got, want) {
						t.Errorf("request = %s; want %s", b, tc.body)
					}
				}
				expectedKey := ""
				if tc.method != "GET" && !tc.nextPage {
					expectedKey = "k"
				}
				if r.Header.Get("Idempotency-Key") != expectedKey {
					t.Errorf("idempotency header = %q", r.Header.Get("Idempotency-Key"))
				}
				if tc.nextPage {
					io.WriteString(w, `{"items":[],"nextOffset":null}`)
				} else {
					io.WriteString(w, `{"id":"obj","version":1}`)
				}
			}, append(strings.Fields(tc.cmd), tc.args...)...)
			if exit != 0 || stderr != "" || !json.Valid([]byte(out)) {
				t.Fatalf("exit=%v out=%s stderr=%s", exit, out, stderr)
			}
		})
	}
}

func TestInvalidWorkspaceDataCommands(t *testing.T) {
	for _, args := range [][]string{
		{"object", "update", "--id", "o", "--version", "1", "--key", "k"},
		{"object", "update", "--id", "o", "--version", "1", "--key", "k", "--properties", "[]"},
		{"object", "update", "--id", "o", "--version", "1", "--key", "k", "--collections", "null"},
		{"view", "create", "--title", "Title", "--key", "k"},
		{"query", "run", "--json", "{}", "--offset", "-1"},
		{"property", "rename", "--id", "../outside", "--name", "test", "--version", "1", "--key", "k"},
	} {
		exit, out, stderr := invoke(t, func(w http.ResponseWriter, r *http.Request) { t.Fatal("unexpected API call") }, args...)
		if exit != 2 || out != "" || !json.Valid([]byte(stderr)) {
			t.Errorf("args %v exit %v out %s stderr %s", args, exit, out, stderr)
		}
	}
}
