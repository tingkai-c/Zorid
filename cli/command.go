package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

type command struct {
	method      string
	workspace   string
	path        []string
	data        map[string]any
	key         string
	resultKey   string
	inputFile   string
	outputFile  string
	contentType string
	query       url.Values
}

var errInvalidWorkspace = errors.New("provide a valid workspace")

// These are CLI flags; workspace is available to every command. An optional
// flag is omitted from the JSON request unless the caller supplies it.
type commandSpec struct {
	method    string
	path      string
	resultKey string
	required  []string
	optional  []string
}

var commands = map[string]commandSpec{
	"object create":   {"POST", "objects", "id", []string{"title", "key"}, []string{"kind"}},
	"object get":      {"GET", "objects/{id}", "id", []string{"id"}, nil},
	"object update":   {"PATCH", "objects/{id}", "id", []string{"id", "version", "key"}, []string{"title", "properties", "collections", "columns"}},
	"property list":   {"GET", "properties", "items", nil, nil},
	"property create": {"POST", "properties", "id", []string{"name", "type", "key"}, []string{"multiple"}},
	"property rename": {"PATCH", "properties/{id}", "id", []string{"id", "name", "version", "key"}, nil},
	"query run":       {"POST", "query", "items", []string{"json"}, []string{"limit", "offset"}},
	"view create":     {"POST", "views", "id", []string{"title", "query", "key"}, []string{"layout", "columns"}},
	"view get":        {"GET", "views/{id}", "id", []string{"id"}, nil},
	"view update":     {"PATCH", "views/{id}", "id", []string{"id", "title", "query", "version", "key"}, []string{"layout", "columns"}},
	"view run":        {"POST", "views/{id}/run", "items", []string{"id"}, []string{"limit", "offset"}},
	"block list":      {"GET", "objects/{object}/document/blocks", "items", []string{"object"}, nil},
	"block get":       {"GET", "objects/{id}/document/blocks/{block}", "block", []string{"id", "block"}, nil},
	"block edit":      {"POST", "objects/{id}/document/blocks/{block}", "block", []string{"id", "operation", "key"}, []string{"block", "text", "expected-text", "source"}},
	"file list":       {"POST", "query", "items", nil, []string{"limit", "offset"}},
	"file get":        {"GET", "files/{id}", "id", []string{"id"}, nil},
	"file upload":     {"POST", "files", "id", []string{"file", "key"}, []string{"id", "content-type"}},
	"file versions":   {"GET", "files/{id}/versions", "items", []string{"id"}, nil},
	"file download":   {"GET", "files/{id}/content", "", []string{"id", "out"}, []string{"version"}},
	"search run":      {"GET", "search", "items", []string{"query"}, []string{"limit", "kind"}},
	"search jobs":     {"GET", "search/jobs", "items", nil, []string{"limit", "offset"}},
	"search retry":    {"POST", "search/jobs/{id}/retry", "id", []string{"id", "key"}, nil},
}

func payloadValue(name, value string) (string, any, error) {
	switch name {
	case "text":
		return name, value, nil
	case "expected-text":
		return "expectedText", value, nil
	case "operation":
		switch value {
		case "replace", "append", "insertAfter", "appendSource":
			return name, value, nil
		default:
			return "", nil, errors.New("--operation expects replace, append, insertAfter or appendSource")
		}
	case "json", "query", "properties", "source":
		raw := strings.TrimSpace(value)
		if !strings.HasPrefix(raw, "{") || !json.Valid([]byte(raw)) {
			return "", nil, fmt.Errorf("--%s expects a JSON object", name)
		}
		if name == "json" {
			name = "query"
		}
		return name, json.RawMessage(raw), nil
	case "columns", "collections":
		var ids []string
		if err := json.Unmarshal([]byte(value), &ids); err != nil || ids == nil {
			return "", nil, fmt.Errorf("--%s expects a JSON array of IDs", name)
		}
		return name, ids, nil
	case "limit", "offset", "version":
		n, err := strconv.ParseInt(value, 10, 64)
		if err != nil || n < 0 || (name != "offset" && n == 0) {
			return "", nil, fmt.Errorf("invalid --%s", name)
		}
		return name, n, nil
	case "type":
		name = "valueType"
	}
	if strings.TrimSpace(value) == "" {
		return "", nil, fmt.Errorf("provide a nonempty %s", name)
	}
	return name, value, nil
}

func parseCommand(args []string, defaultWorkspace string) (command, bool, error) {
	var cmd command
	if len(args) < 2 {
		return cmd, false, errors.New("expected a resource and operation; use --help")
	}
	op := args[0] + " " + args[1]
	spec, ok := commands[op]
	if !ok {
		return cmd, false, errors.New("unknown command; use --help")
	}
	cmd.method = spec.method
	cmd.resultKey = spec.resultKey
	cmd.path = strings.Split(spec.path, "/")
	fs := flag.NewFlagSet(op, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&cmd.workspace, "workspace", defaultWorkspace, "workspace ID")
	for _, group := range [][]string{spec.required, spec.optional} {
		for _, name := range group {
			if name == "multiple" {
				fs.Bool(name, false, "multi-value field")
			} else {
				fs.String(name, "", name)
			}
		}
	}
	if err := fs.Parse(args[2:]); err == flag.ErrHelp {
		return cmd, true, nil
	} else if err != nil || fs.NArg() != 0 {
		return cmd, false, errors.New("invalid command flags; use --help")
	}
	if !validSegment(cmd.workspace) {
		return cmd, false, errInvalidWorkspace
	}
	supplied := map[string]string{}
	fs.Visit(func(f *flag.Flag) { supplied[f.Name] = f.Value.String() })
	for _, name := range spec.required {
		if _, ok := supplied[name]; !ok {
			return cmd, false, fmt.Errorf("provide --%s", name)
		}
	}
	switch op {
	case "search run", "search jobs":
		cmd.query = make(url.Values)
	case "block edit":
		if _, anchored := supplied["block"]; !anchored {
			if supplied["operation"] != "appendSource" {
				return cmd, false, errors.New("provide --block for a text edit")
			}
			if _, guarded := supplied["expected-text"]; guarded {
				return cmd, false, errors.New("provide --block when using --expected-text")
			}
			cmd.path = cmd.path[:len(cmd.path)-1]
		}
	case "file upload":
		if _, ok := supplied["id"]; ok {
			cmd.path = []string{"files", "{id}", "versions"}
		}
	case "file download":
		if version, ok := supplied["version"]; ok {
			if !validSegment(version) {
				return cmd, false, errors.New("provide a valid --version")
			}
			cmd.path = []string{"files", "{id}", "versions", version, "content"}
			delete(supplied, "version")
		}
	}
	if cmd.method != http.MethodGet && op != "file upload" {
		cmd.data = map[string]any{}
	}
	if op == "file list" {
		cmd.data["query"] = map[string]string{"kind": "file"}
	}
	for name, value := range supplied {
		switch name {
		case "workspace":
			continue
		case "file", "out", "content-type":
			if strings.TrimSpace(value) == "" {
				return cmd, false, fmt.Errorf("provide a nonempty --%s", name)
			}
			switch name {
			case "file":
				cmd.inputFile = value
			case "out":
				cmd.outputFile = value
			case "content-type":
				mediaType, params, err := mime.ParseMediaType(value)
				if err != nil || !strings.Contains(mediaType, "/") {
					return cmd, false, errors.New("provide a valid --content-type")
				}
				cmd.contentType = mime.FormatMediaType(mediaType, params)
			}
		case "id", "object", "block":
			if !validSegment(value) {
				return cmd, false, fmt.Errorf("provide a valid --%s", name)
			}
			for index, segment := range cmd.path {
				if segment == "{"+name+"}" {
					cmd.path[index] = value
				}
			}
		case "key":
			if strings.TrimSpace(value) == "" || strings.ContainsAny(value, "\r\n") {
				return cmd, false, errors.New("provide a valid --key for this write")
			}
			cmd.key = value
		case "multiple":
			cmd.data[name] = value == "true"
		default:
			if cmd.query != nil {
				if strings.TrimSpace(value) == "" {
					return cmd, false, fmt.Errorf("provide a nonempty --%s", name)
				}
				if name == "limit" || name == "offset" {
					if _, _, err := payloadValue(name, value); err != nil {
						return cmd, false, err
					}
				}
				if name == "query" {
					name = "q"
				}
				cmd.query.Set(name, value)
				continue
			}
			field, parsed, err := payloadValue(name, value)
			if err != nil {
				return cmd, false, err
			}
			cmd.data[field] = parsed
		}
	}
	if op == "object update" && len(cmd.data) == 1 { // Only the version was supplied.
		return cmd, false, errors.New("specify fields to update")
	}
	if cmd.data["operation"] == "replace" && cmd.data["expectedText"] == nil {
		return cmd, false, errors.New("provide --expected-text for a replace operation")
	}
	if op == "block edit" {
		if cmd.data["operation"] == "appendSource" {
			if cmd.data["source"] == nil || cmd.data["text"] != nil {
				return cmd, false, errors.New("provide --source for appendSource without --text")
			}
		} else if cmd.data["text"] == nil || cmd.data["source"] != nil {
			return cmd, false, errors.New("provide --text for a text edit without --source")
		}
	}
	return cmd, false, nil
}
