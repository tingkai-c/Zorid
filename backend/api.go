package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strings"
)

type object struct {
	ID          string `json:"id"`
	WorkspaceID string `json:"workspaceId"`
	Title       string `json:"title"`
	Version     int64  `json:"version"`
}

type mutation struct {
	Title   string `json:"title"`
	Version *int64 `json:"version,omitempty"`
}

type problem struct {
	status        int
	code, message string
}

func (p *problem) Error() string { return p.code }

func fail(status int, code, message string) error { return &problem{status, code, message} }

var uuidPattern = regexp.MustCompile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

func newAPI(db *sql.DB, stores ...fileStorage) http.Handler {
	return newAPIWithSessions(db, nil, stores...)
}

func newAPIWithSessions(db *sql.DB, sessions *sessionVerifier, stores ...fileStorage) http.Handler {
	mux := http.NewServeMux()
	registerSessionRoutes(mux, db)
	base := "/v1/workspaces/{workspace}"
	registerEndpoint(mux, db, "POST "+base+"/objects", true, 201, createObject)
	registerEndpoint(mux, db, "PATCH "+base+"/objects/{id}", true, 200, patchObject)
	registerEndpoint(mux, db, "GET "+base+"/objects/{id}", false, 200, getObject)
	registerEndpoint(mux, db, "GET "+base+"/properties", false, 200, listProperties)
	registerEndpoint(mux, db, "POST "+base+"/properties", true, 201, createProperty)
	registerEndpoint(mux, db, "PATCH "+base+"/properties/{property}", true, 200, renameProperty)
	registerQueryRoutes(mux, db)
	registerDocumentRoutes(mux, db, base)
	registerCommentRoutes(mux, db, base)
	registerSearchRoutes(mux, db, base)
	var storage fileStorage
	if len(stores) != 0 {
		storage = stores[0]
	}
	registerFileRoutes(mux, db, base, storage)
	return sessions.middleware(mux)
}

type endpointFunc func(*http.Request, *sql.Tx, string, json.RawMessage) (any, error)

func decodeInput(raw json.RawMessage, dst any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	dec.UseNumber()
	if len(raw) == 0 || raw[0] != '{' || dec.Decode(dst) != nil || dec.Decode(new(any)) != io.EOF {
		return fail(400, "invalid_request", "Expected a valid JSON object with supported fields")
	}
	return nil
}

func registerEndpoint(mux *http.ServeMux, db *sql.DB, pattern string, write bool, status int, fn endpointFunc) {
	registerEndpointWithLimit(mux, db, pattern, write, status, 64<<10, fn)
}

func registerEndpointWithLimit(mux *http.ServeMux, db *sql.DB, pattern string, write bool, status int, bodyLimit int64, fn endpointFunc) {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, bodyLimit)
		response, err := runEndpoint(r, db, write, fn)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSONResponse(w, status, response)
	})
}

func writeJSONResponse(w http.ResponseWriter, status int, response []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(response)
}

func writeAPIError(w http.ResponseWriter, err error) {
	var p *problem
	if !errors.As(err, &p) {
		log.Printf("object API: %v", err)
		p = &problem{500, "internal_error", "Unable to complete the operation"}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(p.status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": p.code, "message": p.message}})
}

type endpointInput func() (json.RawMessage, error)

func runEndpoint(r *http.Request, db *sql.DB, write bool, fn endpointFunc) ([]byte, error) {
	return runEndpointWithInput(r, db, write, fn, func() (json.RawMessage, error) {
		var raw json.RawMessage
		if r.Method != "GET" {
			b, err := io.ReadAll(r.Body)
			if err != nil {
				return nil, fail(400, "invalid_request", "Unable to read request")
			}
			raw = bytes.TrimSpace(b)
		}
		return raw, nil
	})
}

func runEndpointWithInput(r *http.Request, db *sql.DB, write bool, fn endpointFunc, input endpointInput) ([]byte, error) {
	ctx := r.Context()
	iso := sql.LevelReadCommitted
	if !write {
		iso = sql.LevelRepeatableRead
	}
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: iso})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	workspace := r.PathValue("workspace")
	actor, err := authorize(ctx, tx, r.Header.Get("Authorization"), workspace, write)
	if err != nil {
		return nil, err
	}
	raw, err := input()
	if err != nil {
		return nil, err
	}
	var hash [32]byte
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if write {
		if key == "" || len(key) > 256 {
			return nil, fail(400, "invalid_idempotency_key", "Provide an Idempotency-Key of 1–256 bytes")
		}
		canonical := map[string]any{}
		if err = decodeInput(raw, &canonical); err != nil {
			return nil, err
		}
		normalized, _ := json.Marshal(canonical)
		hash = sha256.Sum256([]byte(r.Method + " " + r.URL.EscapedPath() + " " + string(normalized)))
		lk, _ := json.Marshal([]string{workspace, actor, key})
		h := sha256.Sum256(lk)
		if _, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock($1)", int64(binary.BigEndian.Uint64(h[:8]))); err != nil {
			return nil, err
		}
		var prev, response []byte
		err = tx.QueryRowContext(ctx, "SELECT request_hash,response FROM object_operations WHERE workspace_id=$1 AND actor_id=$2 AND operation_key=$3", workspace, actor, key).Scan(&prev, &response)
		if err == nil {
			if !bytes.Equal(prev, hash[:]) && !matchesLegacyReceipt(r, raw, prev) {
				return nil, fail(409, "idempotency_conflict", "Operation key was used with different input")
			}
			return response, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	out, err := fn(r, tx, actor, raw)
	if err != nil {
		return nil, err
	}
	response, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	if write {
		var info struct {
			ID string `json:"id"`
		}
		if err = json.Unmarshal(response, &info); err != nil {
			return nil, err
		}
		var target any
		action := r.Pattern
		if strings.Contains(r.Pattern, "/objects") || strings.Contains(r.Pattern, "/views") || strings.Contains(r.Pattern, "/files") || strings.HasSuffix(r.Pattern, "/databases") {
			if uuidPattern.MatchString(info.ID) {
				target = info.ID
			}
			switch r.Pattern {
			case "POST /v1/workspaces/{workspace}/objects/{id}/comment-threads",
				"POST /v1/workspaces/{workspace}/objects/{id}/comment-threads/{thread}/replies":
				target = r.PathValue("id")
			case "PATCH /v1/workspaces/{workspace}/objects/{id}":
				action = "update"
			case "POST /v1/workspaces/{workspace}/objects":
				action = "create"
			case "POST /v1/workspaces/{workspace}/objects/{id}/document/updates":
				action = "document_update"
			case "POST /v1/workspaces/{workspace}/objects/{id}/document/blocks",
				"POST /v1/workspaces/{workspace}/objects/{id}/document/blocks/{block}":
				action = "block_edit"
			}
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO object_operations(workspace_id,actor_id,operation_key,request_hash,action,object_id,response) VALUES ($1,$2,$3,$4,$5,$6,$7)`, workspace, actor, key, hash[:], action, target, string(response))
		if err != nil {
			return nil, err
		}
	}
	return response, tx.Commit()
}

// Phase-one receipts used the decoded title/version and object ID as their fingerprint.
func matchesLegacyReceipt(r *http.Request, raw json.RawMessage, previous []byte) bool {
	if !strings.HasSuffix(r.Pattern, "/objects") && !strings.HasSuffix(r.Pattern, "/objects/{id}") {
		return false
	}
	var input mutation
	if decodeInput(raw, &input) != nil {
		return false
	}
	payload, _ := json.Marshal(struct {
		ID    string
		Input mutation
	}{r.PathValue("id"), input})
	h := sha256.Sum256(payload)
	return bytes.Equal(h[:], previous)
}

func invalidField(id, msg string) error {
	return fail(400, "invalid_property", fmt.Sprintf("Property %s: %s", id, msg))
}

func authorize(ctx context.Context, tx *sql.Tx, auth, workspace string, write bool) (string, error) {
	if identity, ok := ctx.Value(sessionIdentityKey{}).(sessionIdentity); ok {
		return authorizeSession(ctx, tx, identity, workspace, write)
	}
	token, ok := bearerToken(auth)
	if !ok {
		return "", unauthorized()
	}
	digest := sha256.Sum256([]byte(token))
	var actor, allowedWorkspace, role string
	err := tx.QueryRowContext(ctx, `SELECT actor_id,workspace_id,role FROM credentials
 JOIN memberships USING (workspace_id,actor_id) WHERE token_hash=$1 FOR SHARE OF memberships,credentials`, digest[:]).Scan(&actor, &allowedWorkspace, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", unauthorized()
	}
	if err != nil {
		return "", err
	}
	if workspace != allowedWorkspace || (write && role != "writer") {
		return "", fail(403, "forbidden", "Permission denied")
	}
	return actor, nil
}
