package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"errors"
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

func (p *problem) Error() string                  { return p.code }
func fail(status int, code, message string) error { return &problem{status, code, message} }

var uuidPattern = regexp.MustCompile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

const objectColumns = "id, workspace_id, title, version"

func newAPI(db *sql.DB) http.Handler {
	mux := http.NewServeMux()
	for _, pattern := range []string{"POST /v1/workspaces/{workspace}/objects", "GET /v1/workspaces/{workspace}/objects/{id}", "PATCH /v1/workspaces/{workspace}/objects/{id}"} {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
			out, status, err := handleObject(r, db)
			if err != nil {
				var p *problem
				if !errors.As(err, &p) {
					log.Printf("object API: %v", err)
					p = &problem{500, "internal_error", "Unable to complete the operation"}
				}
				w.WriteHeader(p.status)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": p.code, "message": p.message}})
				return
			}
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(out)
		})
	}
	return mux
}

func authorize(ctx context.Context, tx *sql.Tx, auth, workspace string, write bool) (string, error) {
	scheme, token, ok := strings.Cut(auth, " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" {
		return "", fail(401, "unauthorized", "A valid bearer token is required")
	}
	digest := sha256.Sum256([]byte(token))
	var actor, allowedWorkspace, role string
	err := tx.QueryRowContext(ctx, `SELECT actor_id,workspace_id,role FROM credentials
 JOIN memberships USING (workspace_id,actor_id) WHERE token_hash=$1 FOR SHARE OF memberships,credentials`, digest[:]).Scan(&actor, &allowedWorkspace, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", fail(401, "unauthorized", "A valid bearer token is required")
	}
	if err != nil {
		return "", err
	}
	if workspace != allowedWorkspace || (write && role != "writer") {
		return "", fail(403, "forbidden", "Permission denied")
	}
	return actor, nil
}

func readObject(ctx context.Context, tx *sql.Tx, workspace, id string) (object, error) {
	var o object
	err := tx.QueryRowContext(ctx, "SELECT "+objectColumns+" FROM objects WHERE workspace_id=$1 AND id=$2", workspace, id).Scan(&o.ID, &o.WorkspaceID, &o.Title, &o.Version)
	if errors.Is(err, sql.ErrNoRows) {
		err = fail(404, "not_found", "Object not found")
	}
	return o, err
}

func handleObject(r *http.Request, db *sql.DB) (object, int, error) {
	ctx := r.Context()
	workspace, id := r.PathValue("workspace"), r.PathValue("id")
	write := r.Method == http.MethodPost || r.Method == http.MethodPatch
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return object{}, 0, err
	}
	defer tx.Rollback()
	actor, err := authorize(ctx, tx, r.Header.Get("Authorization"), workspace, write)
	if err != nil {
		return object{}, 0, err
	}
	if id != "" && !uuidPattern.MatchString(id) {
		return object{}, 0, fail(404, "not_found", "Object not found")
	}
	if !write {
		o, err := readObject(ctx, tx, workspace, id)
		return o, 200, err
	}
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" || len(key) > 256 {
		return object{}, 0, fail(400, "invalid_idempotency_key", "Provide an Idempotency-Key of 1–256 bytes")
	}
	var input mutation
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err = dec.Decode(&input); err != nil || dec.Decode(&struct{}{}) != io.EOF {
		return object{}, 0, fail(400, "invalid_request", "Expected one JSON object containing title and, on update, version")
	}
	if strings.TrimSpace(input.Title) == "" || strings.ContainsRune(input.Title, 0) {
		return object{}, 0, fail(400, "invalid_title", "Provide a nonempty title")
	}
	if (id == "" && input.Version != nil) || (id != "" && (input.Version == nil || *input.Version < 1)) {
		return object{}, 0, fail(400, "invalid_version", "Provide a positive version on update only")
	}

	// Serialize competing retries even before the first receipt has been inserted.
	lockBytes, _ := json.Marshal([]string{workspace, actor, key})
	lockHash := sha256.Sum256(lockBytes)
	if _, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock($1)", int64(binary.BigEndian.Uint64(lockHash[:8]))); err != nil {
		return object{}, 0, err
	}
	payload, _ := json.Marshal(struct {
		ID    string
		Input mutation
	}{id, input})
	fingerprint := sha256.Sum256(payload)
	var previousHash, response []byte
	err = tx.QueryRowContext(ctx, "SELECT request_hash,response FROM object_operations WHERE workspace_id=$1 AND actor_id=$2 AND operation_key=$3", workspace, actor, key).Scan(&previousHash, &response)
	status := http.StatusOK
	if id == "" {
		status = http.StatusCreated
	}
	var o object
	if err == nil {
		if !bytes.Equal(previousHash, fingerprint[:]) {
			return object{}, 0, fail(409, "idempotency_conflict", "Operation key was used with different input")
		}
		err = json.Unmarshal(response, &o)
		return o, status, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return object{}, 0, err
	}
	var row *sql.Row
	action := "create"
	if id == "" {
		row = tx.QueryRowContext(ctx, "INSERT INTO objects(workspace_id,title) VALUES ($1,$2) RETURNING "+objectColumns, workspace, input.Title)
	} else {
		action = "update"
		row = tx.QueryRowContext(ctx, "UPDATE objects SET title=$3, version=version+1 WHERE workspace_id=$1 AND id=$2 AND version=$4 RETURNING "+objectColumns, workspace, id, input.Title, *input.Version)
	}
	err = row.Scan(&o.ID, &o.WorkspaceID, &o.Title, &o.Version)
	if errors.Is(err, sql.ErrNoRows) && id != "" {
		if _, err = readObject(ctx, tx, workspace, id); err != nil {
			return object{}, 0, err
		}
		return object{}, 0, fail(409, "version_conflict", "Object has changed; read its current version before retrying")
	}
	if err != nil {
		return object{}, 0, err
	}
	response, _ = json.Marshal(o)
	_, err = tx.ExecContext(ctx, `INSERT INTO object_operations(workspace_id,actor_id,operation_key,request_hash,action,object_id,response)
 VALUES ($1,$2,$3,$4,$5,$6,$7)`, workspace, actor, key, fingerprint[:], action, o.ID, string(response))
	if err != nil {
		return object{}, 0, err
	}
	return o, status, tx.Commit()
}
