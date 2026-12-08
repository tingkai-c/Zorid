// Command klac gives agents a non-interactive client for the Klac API.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"time"
)

const usage = `klac object create --title TITLE --key OPERATION_ID
klac object get --id OBJECT_ID
klac object update --id OBJECT_ID --title TITLE --version VERSION --key OPERATION_ID

Set KLAC_API_URL to the API base URL, KLAC_WORKSPACE to the workspace ID,
and KLAC_TOKEN to the actor's bearer token. --workspace overrides KLAC_WORKSPACE.
Reuse the same --key for retries of the same write. Use a fresh key for a new write.
Success returns an object as JSON on stdout. Errors return JSON on stderr.
`

type problem struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type envelope struct {
	Error problem `json:"error"`
}

func fail(w io.Writer, status int, code, message string) int {
	_ = json.NewEncoder(w).Encode(envelope{problem{code, message}})
	return status
}

func validSegment(value string) bool {
	return value != "" && value != "." && value != ".." && !strings.ContainsAny(value, "/\\%?#\r\n\t ")
}

func run(ctx context.Context, args []string, getenv func(string) string, client *http.Client, out, errOut io.Writer) int {
	if len(args) == 1 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Fprint(out, usage)
		return 0
	}
	invalid := func(message string) int { return fail(errOut, 2, "invalid_arguments", message) }
	if len(args) < 2 || args[0] != "object" {
		return invalid("expected klac object create|get|update; use --help")
	}
	fs := flag.NewFlagSet(args[1], flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	workspace := fs.String("workspace", getenv("KLAC_WORKSPACE"), "workspace ID")
	var id, title, key string
	var version int64
	var method string
	switch args[1] {
	case "create":
		method = http.MethodPost
	case "get":
		method = http.MethodGet
	case "update":
		method = http.MethodPatch
	default:
		return invalid("unknown object command; use --help")
	}
	if method != http.MethodPost {
		fs.StringVar(&id, "id", "", "object ID")
	}
	if method != http.MethodGet {
		fs.StringVar(&title, "title", "", "object title")
		fs.StringVar(&key, "key", "", "idempotency key")
	}
	if method == http.MethodPatch {
		fs.Int64Var(&version, "version", 0, "expected object version")
	}
	if err := fs.Parse(args[2:]); err == flag.ErrHelp {
		fmt.Fprint(out, usage)
		return 0
	} else if err != nil || fs.NArg() != 0 {
		return invalid("invalid command flags; use --help")
	}
	if !validSegment(*workspace) || (method != http.MethodPost && !validSegment(id)) {
		return invalid("provide a valid workspace and object ID for this command")
	}
	if method == http.MethodPatch && version < 1 {
		return invalid("--version must be a positive integer")
	}
	var body bytes.Buffer
	if method != http.MethodGet {
		if strings.TrimSpace(title) == "" || strings.TrimSpace(key) == "" || strings.ContainsAny(key, "\r\n") {
			return invalid("write commands require --title and --key")
		}
		payload := struct {
			Title   string `json:"title"`
			Version int64  `json:"version,omitempty"`
		}{title, version}
		if err := json.NewEncoder(&body).Encode(payload); err != nil {
			return fail(errOut, 1, "encoding_error", "could not encode the request")
		}
	}
	token := getenv("KLAC_TOKEN")
	if token == "" {
		return invalid("set KLAC_TOKEN to an actor credential")
	}
	base, err := url.Parse(getenv("KLAC_API_URL"))
	if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return invalid("set KLAC_API_URL to an HTTP(S) base URL")
	}
	endpoint := base.JoinPath("v1", "workspaces", *workspace, "objects")
	if id != "" {
		endpoint = endpoint.JoinPath(id)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), &body)
	if err != nil {
		return invalid("could not construct the request")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	if method != http.MethodGet {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
	}
	resp, err := client.Do(req)
	if err != nil {
		return fail(errOut, 1, "transport_error", "API request did not complete")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var api envelope
		if json.NewDecoder(resp.Body).Decode(&api) != nil || api.Error.Code == "" {
			return fail(errOut, 1, "http_error", fmt.Sprintf("API returned HTTP %d", resp.StatusCode))
		}
		return fail(errOut, 1, strings.ReplaceAll(api.Error.Code, token, "[redacted]"), strings.ReplaceAll(api.Error.Message, token, "[redacted]"))
	}
	var object map[string]json.RawMessage
	if json.NewDecoder(resp.Body).Decode(&object) != nil || object["id"] == nil {
		return fail(errOut, 1, "invalid_response", "API response is missing an object")
	}
	if err := json.NewEncoder(out).Encode(object); err != nil {
		return fail(errOut, 1, "output_error", "could not write the response")
	}
	return 0
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	client := &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	os.Exit(run(ctx, os.Args[1:], os.Getenv, client, os.Stdout, os.Stderr))
}
