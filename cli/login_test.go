package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestLoginAndSubsequentAPIRequests(t *testing.T) {
	env := map[string]string{"XDG_CONFIG_HOME": t.TempDir()}
	getenv := func(key string) string { return env[key] }
	var exchanges atomic.Int32
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/auth/device/code", "/api/auth/device/token":
			var payload map[string]string
			if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&payload) != nil || payload["client_id"] != deviceClientID {
				t.Error("invalid device request")
			}
			if r.URL.Path == "/api/auth/device/code" {
				fmt.Fprintf(w, `{"device_code":"device-secret","user_code":"ABCD-EFGH","verification_uri":"http://%s/device","expires_in":30,"interval":1}`, r.Host)
			} else {
				if payload["device_code"] != "device-secret" || payload["grant_type"] != "urn:ietf:params:oauth:grant-type:device_code" {
					t.Error("invalid poll request")
				}
				io.WriteString(w, `{"access_token":"session-secret"}`)
			}
		case "/api/auth/token":
			if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer session-secret" {
				t.Error("invalid JWT exchange")
			}
			fmt.Fprintf(w, `{"token":"jwt-%d"}`, exchanges.Add(1))
		default:
			t.Errorf("unexpected auth endpoint %q", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer auth.Close()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/me":
			if r.Header.Get("Authorization") != "Bearer jwt-1" {
				t.Error("login did not use the exchanged JWT")
			}
			io.WriteString(w, `{"workspaceId":"w1","actorId":"a1"}`)
		case "/v1/workspaces/w1/objects/o1":
			if r.Header.Get("Authorization") != "Bearer jwt-2" {
				t.Error("API command did not exchange for a fresh JWT")
			}
			io.WriteString(w, `{"id":"o1"}`)
		case "/v1/workspaces/agent/objects/o1":
			if r.Header.Get("Authorization") != "Bearer agent-secret" {
				t.Error("API command did not prioritize the agent token")
			}
			io.WriteString(w, `{"id":"o1"}`)
		default:
			t.Errorf("unexpected API endpoint %q", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer api.Close()
	env["ZORID_API_URL"] = api.URL
	env["ZORID_AUTH_URL"] = auth.URL

	var out, stderr bytes.Buffer
	invoke := func(args ...string) int {
		out.Reset()
		stderr.Reset()
		return run(context.Background(), args, getenv, api.Client(), &out, &stderr)
	}
	if exit := invoke("login", "--no-browser"); exit != 0 || strings.TrimSpace(out.String()) != `{"workspaceId":"w1","actorId":"a1"}` {
		t.Fatalf("login exit=%d stdout=%s stderr=%s", exit, &out, &stderr)
	}
	if !strings.Contains(stderr.String(), "Open "+auth.URL+"/device\nEnter code ABCD-EFGH\n") || strings.Contains(stderr.String(), "secret") {
		t.Fatalf("unexpected login instructions %q", &stderr)
	}
	path, err := sessionPath(getenv)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatalf("session mode = %v", info.Mode())
	}
	data, err := os.ReadFile(path)
	if err != nil || !bytes.Contains(data, []byte("session-secret")) || bytes.Contains(data, []byte("jwt-1")) {
		t.Fatal("expected only the session token on disk")
	}

	delete(env, "ZORID_API_URL")
	delete(env, "ZORID_AUTH_URL")
	if exit := invoke("object", "get", "--id", "o1"); exit != 0 {
		t.Fatalf("saved session exit=%d stderr=%s", exit, &stderr)
	}
	env["ZORID_API_URL"] = auth.URL
	if exit := invoke("object", "get", "--id", "o1"); exit != 2 || exchanges.Load() != 2 {
		t.Fatalf("changed API base exit=%d, exchanges=%d", exit, exchanges.Load())
	}
	env["ZORID_API_URL"] = api.URL
	env["ZORID_WORKSPACE"] = "agent"
	env["ZORID_TOKEN"] = "agent-secret"
	if exit := invoke("object", "get", "--id", "o1"); exit != 0 || exchanges.Load() != 2 {
		t.Fatalf("agent credential exit=%d stderr=%s", exit, &stderr)
	}
}

func TestLoginURLs(t *testing.T) {
	saved := loginSession{APIURL: "https://api.example.com", AuthURL: "https://auth.example.com"}
	for _, tc := range []struct {
		name, api, auth, wantAPI, wantAuth, invalidEnv string
		saved                                          loginSession
	}{
		{name: "Compose defaults", wantAPI: "http://localhost:8088", wantAuth: "http://localhost:8088"},
		{name: "saved servers", saved: saved, wantAPI: saved.APIURL, wantAuth: saved.AuthURL},
		{name: "same explicit API", saved: saved, api: saved.APIURL + "/", wantAPI: saved.APIURL, wantAuth: saved.AuthURL},
		{name: "new API", saved: saved, api: "https://new.example.com", wantAPI: "https://new.example.com", wantAuth: "https://new.example.com"},
		{name: "new auth", saved: saved, auth: "https://new.example.com", wantAPI: saved.APIURL, wantAuth: "https://new.example.com"},
		{name: "insecure API", api: "http://api.example.com", invalidEnv: "ZORID_API_URL"},
		{name: "insecure auth", auth: "http://auth.example.com", invalidEnv: "ZORID_AUTH_URL"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := map[string]string{"ZORID_API_URL": tc.api, "ZORID_AUTH_URL": tc.auth}
			api, auth, err := loginURLs(func(k string) string { return env[k] }, tc.saved)
			if tc.invalidEnv != "" {
				if err == nil || !strings.Contains(err.Error(), tc.invalidEnv) {
					t.Fatalf("validation error = %v", err)
				}
				return
			}
			if err != nil || api.String() != tc.wantAPI || auth.String() != tc.wantAuth {
				t.Fatalf("API = %v, auth = %v, error = %v", api, auth, err)
			}
		})
	}
}

func TestBrowserCommand(t *testing.T) {
	const link = "http://localhost:8088/device"
	for _, tc := range []struct {
		name, goos             string
		env                    map[string]string
		interactive, noBrowser bool
		want                   []string
	}{
		{name: "X11", goos: "linux", interactive: true, env: map[string]string{"DISPLAY": ":0"}, want: []string{"xdg-open", link}},
		{name: "Wayland", goos: "linux", interactive: true, env: map[string]string{"WAYLAND_DISPLAY": "wayland-0"}, want: []string{"xdg-open", link}},
		{name: "macOS", goos: "darwin", interactive: true, want: []string{"open", link}},
		{name: "Windows", goos: "windows", interactive: true, want: []string{"rundll32.exe", "url.dll,FileProtocolHandler", link}},
		{name: "headless", goos: "linux", interactive: true},
		{name: "nonterminal", goos: "darwin"},
		{name: "opt out", goos: "darwin", interactive: true, noBrowser: true},
		{name: "SSH with X11 forwarding", goos: "linux", interactive: true, env: map[string]string{"DISPLAY": ":1", "SSH_CONNECTION": "remote"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := browserCommand(tc.goos, func(k string) string { return tc.env[k] }, tc.interactive, tc.noBrowser, link)
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("browser command = %v, want %v", got, tc.want)
			}
		})
	}
}
