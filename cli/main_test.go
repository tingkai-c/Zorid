package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func invoke(t *testing.T, h http.HandlerFunc, args ...string) (int, string, string) {
	t.Helper()
	server := httptest.NewServer(h)
	defer server.Close()
	env := map[string]string{"ZORID_API_URL": server.URL, "ZORID_WORKSPACE": "w1", "ZORID_TOKEN": "secret-agent-token"}
	var out, errOut bytes.Buffer
	exit := run(context.Background(), args, func(k string) string { return env[k] }, server.Client(), &out, &errOut)
	return exit, out.String(), errOut.String()
}

func TestEnvironmentCompatibility(t *testing.T) {
	env := map[string]string{"KLAC_WORKSPACE": "old-workspace"}
	getenv := func(key string) string { return env[key] }
	if got := zoridEnv(getenv, "WORKSPACE"); got != "old-workspace" {
		t.Errorf("legacy workspace = %q", got)
	}
	env["ZORID_WORKSPACE"] = "new-workspace"
	if got := zoridEnv(getenv, "WORKSPACE"); got != "new-workspace" {
		t.Errorf("preferred workspace = %q", got)
	}
}

func TestObjectCommands(t *testing.T) {
	cases := []struct {
		cmd, method, path, key, wantBody string
		args                             []string
	}{
		{"create", "POST", "/v1/workspaces/w1/objects", "retry1", "{\"title\":\"小林\"}", []string{"--title", "小林", "--key", "retry1"}},
		{"get", "GET", "/v1/workspaces/w2/objects/o1", "", "", []string{"--id", "o1", "--workspace", "w2"}},
		{"update", "PATCH", "/v1/workspaces/w1/objects/o1", "retry2", "{\"title\":\"小林\",\"version\":2}", []string{"--id", "o1", "--title", "小林", "--version", "2", "--key", "retry2"}},
	}
	for _, tc := range cases {
		t.Run(tc.cmd, func(t *testing.T) {
			exit, out, stderr := invoke(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != tc.method || r.URL.Path != tc.path {
					t.Errorf("route = %s %s", r.Method, r.URL.Path)
				}
				if r.Header.Get("Authorization") != "Bearer secret-agent-token" || r.Header.Get("Idempotency-Key") != tc.key {
					t.Error("incorrect headers")
				}
				b, err := io.ReadAll(r.Body)
				if err != nil || strings.TrimSpace(string(b)) != tc.wantBody {
					t.Errorf("body = %s (err=%v)", b, err)
				}
				io.WriteString(w, `{"id":"o1","title":"小林","workspaceId":"w1","version":3}`)
			}, append([]string{"object", tc.cmd}, tc.args...)...)
			var obj struct{ ID string }
			if exit != 0 || stderr != "" || json.Unmarshal([]byte(out), &obj) != nil || obj.ID != "o1" {
				t.Errorf("exit=%d stdout=%s stderr=%s", exit, out, stderr)
			}
		})
	}
}

func TestCommandErrors(t *testing.T) {
	for _, args := range [][]string{
		{"object", "create", "--key", "op"},
		{"object", "create", "--title", "Title"},
		{"object", "get", "--id", "../outside"},
		{"object", "update", "--id", "o1", "--key", "op", "--title", "Title", "--version", "-1"},
	} {
		exit, out, stderr := invoke(t, func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected request") }, args...)
		if exit != 2 || out != "" || !json.Valid([]byte(stderr)) {
			t.Errorf("args=%v exit=%d stdout=%s stderr=%s", args, exit, out, stderr)
		}
	}
}

func TestErrorsStayOnStderr(t *testing.T) {
	for _, tc := range []struct {
		status         int
		response, code string
	}{
		{401, `{"error":{"code":"unauthorized","message":"secret-agent-token is invalid"}}`, "unauthorized"},
		{409, `{"error":{"code":"conflict","message":"stale title version"}}`, "conflict"},
		{502, "bad gateway", "http_error"},
		{200, "{}", "invalid_response"},
	} {
		exit, out, stderr := invoke(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(tc.status); io.WriteString(w, tc.response) }, "object", "get", "--id", "o1")
		var api envelope
		if exit != 1 || out != "" || json.Unmarshal([]byte(stderr), &api) != nil || api.Error.Code != tc.code || strings.Contains(stderr, "secret-agent-token") {
			t.Errorf("exit=%d stdout=%s stderr=%s", exit, out, stderr)
		}
	}
}
