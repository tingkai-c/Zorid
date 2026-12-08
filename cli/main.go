// Command klac gives agents a non-interactive client for the Klac API.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"time"
)

const usage = `klac object create --title TITLE [--kind document|file|collection] --key KEY
klac object get --id ID
klac object update --id ID --version N --key KEY [--title TITLE] [--properties JSON] [--collections JSON] [--columns JSON]
klac property list
klac property create --name NAME --type text|number|date|boolean|reference [--multiple] --key KEY
klac property rename --id ID --name NAME --version N --key KEY
klac query run --json QUERY [--limit N] [--offset N]
klac view create --title TITLE --query QUERY [--layout list|table] [--columns JSON] --key KEY
klac view get --id ID
klac view update --id ID --title TITLE --query QUERY [--layout list|table] [--columns JSON] --version N --key KEY
klac view run --id ID [--limit N] [--offset N]
klac block list --object OBJECT_ID
klac block get --id OBJECT_ID --block BLOCK_ID
klac block edit --id OBJECT_ID --block BLOCK_ID --operation replace|append|insertAfter --text TEXT [--expected-text OLD_TEXT] --key KEY
klac block edit --id OBJECT_ID --operation appendSource --source JSON [--block BLOCK_ID] [--expected-text OLD_TEXT] --key KEY
klac file list [--limit N] [--offset N]
klac file get --id FILE_ID
klac file upload --file PATH --key KEY [--id FILE_ID] [--content-type MIME]
klac file versions --id FILE_ID
klac file download --id FILE_ID --out PATH [--version VERSION_ID]
klac search run --query TEXT [--limit N] [--kind document|file|collection|view]
klac search jobs [--limit N] [--offset N]
klac search retry --id JOB_ID --key KEY

Set KLAC_API_URL to the API base URL, KLAC_WORKSPACE to the workspace ID,
and KLAC_TOKEN to the actor's bearer token. --workspace overrides KLAC_WORKSPACE.
Reuse the same --key for retries of the same write. Use a fresh key for a new write.
Success returns JSON on stdout. Errors return JSON on stderr.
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
	cmd, help, err := parseCommand(args, getenv("KLAC_WORKSPACE"))
	if help {
		fmt.Fprint(out, usage)
		return 0
	}
	if err != nil {
		return invalid(err.Error())
	}
	token := getenv("KLAC_TOKEN")
	if token == "" {
		return invalid("set KLAC_TOKEN to an actor credential")
	}
	base, err := url.Parse(getenv("KLAC_API_URL"))
	if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return invalid("set KLAC_API_URL to an HTTP(S) base URL")
	}
	endpoint := base.JoinPath("v1", "workspaces", cmd.workspace)
	endpoint = endpoint.JoinPath(cmd.path...)
	endpoint.RawQuery = cmd.query.Encode()
	var jsonBody bytes.Buffer
	var body io.Reader = &jsonBody
	if cmd.data != nil {
		if err := json.NewEncoder(&jsonBody).Encode(cmd.data); err != nil {
			return fail(errOut, 1, "encoding_error", "could not encode the request")
		}
	}
	var upload fileUpload
	if cmd.inputFile != "" {
		upload, err = prepareFileUpload(cmd.inputFile, cmd.contentType)
		if err != nil {
			return fail(errOut, 1, "input_error", err.Error())
		}
		defer upload.file.Close()
		body = upload.body()
	}
	req, err := http.NewRequestWithContext(ctx, cmd.method, endpoint.String(), body)
	if err != nil {
		return invalid("could not construct the request")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	if cmd.data != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if upload.file != nil {
		upload.setHeaders(req)
	}
	if cmd.outputFile != "" {
		req.Header.Set("Accept", "application/octet-stream")
	}
	if cmd.key != "" {
		req.Header.Set("Idempotency-Key", cmd.key)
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
	if cmd.outputFile != "" {
		return saveFileDownload(resp, cmd.outputFile, out, errOut)
	}
	var object map[string]json.RawMessage
	if json.NewDecoder(resp.Body).Decode(&object) != nil || object[cmd.resultKey] == nil {
		return fail(errOut, 1, "invalid_response", "API response is missing "+cmd.resultKey)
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
