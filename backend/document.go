package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const documentCheckpointInterval = 32

type documentUpdate struct {
	Sequence int64  `json:"sequence"`
	Update   []byte `json:"update"`
}

type documentState struct {
	ID         string           `json:"id"`
	Through    int64            `json:"through"`
	Checkpoint *documentUpdate  `json:"checkpoint,omitempty"`
	Updates    []documentUpdate `json:"updates"`
}

type documentEdit struct {
	Operation    string           `json:"operation"`
	Text         *string          `json:"text,omitempty"`
	ExpectedText *string          `json:"expectedText,omitempty"`
	Source       *sourceReference `json:"source,omitempty"`
}

type sourceReference struct {
	WorkspaceID string  `json:"workspaceId"`
	ObjectID    string  `json:"objectId"`
	VersionID   *string `json:"versionId,omitempty"`
	Page        *int64  `json:"page,omitempty"`
	BlockID     *string `json:"blockId,omitempty"`
}

type documentBlock struct {
	ID     string           `json:"id"`
	Type   string           `json:"type"`
	Text   string           `json:"text"`
	Source *sourceReference `json:"source,omitempty"`
}

type documentResult struct {
	ID       string         `json:"id"`
	Sequence int64          `json:"sequence"`
	Block    *documentBlock `json:"block,omitempty"`
}

type listedDocumentBlock struct {
	documentBlock
	Depth int `json:"depth"`
}

type documentBlockList struct {
	ID       string                `json:"id"`
	Sequence int64                 `json:"sequence"`
	Items    []listedDocumentBlock `json:"items"`
}

func registerDocumentRoutes(mux *http.ServeMux, db *sql.DB, base string) {
	path := base + "/objects/{id}/document"
	registerEndpoint(mux, db, "GET "+path, false, 200, getDocument)
	registerEndpointWithLimit(mux, db, "POST "+path+"/updates", true, 200, (4<<20)+1024, postDocumentUpdate)
	registerEndpoint(mux, db, "GET "+path+"/blocks", false, 200, listDocumentBlocks)
	registerEndpoint(mux, db, "GET "+path+"/blocks/{block}", false, 200, getDocumentBlock)
	registerEndpoint(mux, db, "POST "+path+"/blocks/{block}", true, 200, editDocumentBlock)
	registerEndpoint(mux, db, "POST "+path+"/blocks", true, 200, editDocumentBlock)
}

func loadDocument(r *http.Request, tx *sql.Tx, after int64, lock bool) (documentState, error) {
	return loadObjectDocument(r.Context(), tx, r.PathValue("workspace"), r.PathValue("id"), after, lock)
}

func loadObjectDocument(ctx context.Context, tx *sql.Tx, ws, id string, after int64, lock bool) (documentState, error) {
	state := documentState{Updates: []documentUpdate{}}
	if !uuidPattern.MatchString(id) {
		return state, fail(404, "not_found", "Object not found")
	}
	err := tx.QueryRowContext(ctx, "SELECT id::text FROM objects WHERE workspace_id=$1 AND id=$2", ws, id).Scan(&state.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return state, fail(404, "not_found", "Object not found")
	}
	if err != nil {
		return state, err
	}
	query := "SELECT sequence,checkpoint_sequence,checkpoint FROM documents WHERE workspace_id=$1 AND object_id=$2"
	if lock {
		_, err = tx.ExecContext(ctx, `INSERT INTO documents (workspace_id,object_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, ws, id)
		if err != nil {
			return state, err
		}
		query += " FOR UPDATE"
	}
	var checkpoint documentUpdate
	err = tx.QueryRowContext(ctx, query, ws, id).Scan(&state.Through, &checkpoint.Sequence, &checkpoint.Update)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return state, err
	}
	if after > state.Through {
		return state, fail(409, "document_cursor_ahead", "The document cursor is ahead of the current sequence")
	}
	if checkpoint.Sequence > after {
		state.Checkpoint = &checkpoint
		after = checkpoint.Sequence
	}
	if after == state.Through {
		return state, nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT sequence,update_bytes FROM document_updates
		WHERE workspace_id=$1 AND object_id=$2 AND sequence>$3 AND sequence<=$4 ORDER BY sequence`, ws, id, after, state.Through)
	if err != nil {
		return state, err
	}
	defer rows.Close()
	for rows.Next() {
		var update documentUpdate
		if err := rows.Scan(&update.Sequence, &update.Update); err != nil {
			return state, err
		}
		state.Updates = append(state.Updates, update)
	}
	return state, rows.Err()
}

func getDocument(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
	var after int64
	if cursor := r.URL.Query().Get("after"); cursor != "" {
		var err error
		after, err = strconv.ParseInt(cursor, 10, 64)
		if err != nil || after < 0 {
			return nil, fail(400, "invalid_document_cursor", "The document cursor must be a nonnegative integer")
		}
	}
	return loadDocument(r, tx, after, false)
}

func postDocumentUpdate(r *http.Request, tx *sql.Tx, _ string, raw json.RawMessage) (any, error) {
	var input struct {
		Update []byte `json:"update"`
	}
	if err := decodeInput(raw, &input); err != nil {
		return nil, err
	}
	if len(input.Update) == 0 || len(input.Update) > 3<<20 {
		return nil, fail(400, "invalid_document_update", "Provide a nonempty Yjs update of at most 3 MiB")
	}
	state, err := loadDocument(r, tx, 0, true)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(input.Update)
	var existing int64
	err = tx.QueryRowContext(r.Context(), `SELECT sequence FROM document_updates WHERE workspace_id=$1 AND object_id=$2 AND client_digest=$3`,
		r.PathValue("workspace"), state.ID, digest[:]).Scan(&existing)
	if err == nil {
		return documentResult{ID: state.ID, Sequence: existing}, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if _, err = runDocumentHelper(r.Context(), documentHelperInput{Operation: "validate", Update: input.Update, Updates: [][]byte{}}); err != nil {
		return nil, err
	}
	return appendDocumentUpdate(r, tx, state, input.Update, digest[:], nil)
}

func (state documentState) helperUpdates() [][]byte {
	updates := make([][]byte, 0, 1+len(state.Updates))
	if state.Checkpoint != nil {
		updates = append(updates, state.Checkpoint.Update)
	}
	for _, update := range state.Updates {
		updates = append(updates, update.Update)
	}
	return updates
}

func appendDocumentUpdate(r *http.Request, tx *sql.Tx, state documentState, update, digest []byte, block *documentBlock) (documentResult, error) {
	ctx, ws := r.Context(), r.PathValue("workspace")
	next := state.Through + 1
	var clientDigest any
	if digest != nil {
		clientDigest = digest
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO document_updates
		(workspace_id,object_id,sequence,update_bytes,client_digest) VALUES ($1,$2,$3,$4,$5)`, ws, state.ID, next, update, clientDigest)
	if err != nil {
		return documentResult{}, err
	}
	if next%documentCheckpointInterval == 0 {
		updates := append(state.helperUpdates(), update)
		merged, err := runDocumentHelper(ctx, documentHelperInput{Operation: "merge", Updates: updates})
		if err != nil {
			return documentResult{}, err
		}
		if len(merged.Update) == 0 {
			return documentResult{}, errors.New("document helper returned no checkpoint")
		}
		_, err = tx.ExecContext(ctx, `UPDATE documents SET sequence=$3,checkpoint_sequence=$3,checkpoint=$4 WHERE workspace_id=$1 AND object_id=$2`,
			ws, state.ID, next, merged.Update)
		if err != nil {
			return documentResult{}, err
		}
	} else if _, err := tx.ExecContext(ctx, `UPDATE documents SET sequence=$3 WHERE workspace_id=$1 AND object_id=$2`, ws, state.ID, next); err != nil {
		return documentResult{}, err
	}
	return documentResult{ID: state.ID, Sequence: next, Block: block}, nil
}

func listDocumentBlocks(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
	state, err := loadDocument(r, tx, 0, false)
	if err != nil {
		return nil, err
	}
	result, err := runDocumentHelper(r.Context(), documentHelperInput{
		Operation: "list", Updates: state.helperUpdates(),
	})
	if err != nil {
		return nil, err
	}
	if result.Items == nil {
		return nil, errors.New("document helper returned no block list")
	}
	return documentBlockList{ID: state.ID, Sequence: state.Through, Items: result.Items}, nil
}

func getDocumentBlock(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
	state, err := loadDocument(r, tx, 0, false)
	if err != nil {
		return nil, err
	}
	result, err := runDocumentHelper(r.Context(), documentHelperInput{
		Operation: "read", BlockID: r.PathValue("block"), Updates: state.helperUpdates(),
	})
	if err != nil {
		return nil, err
	}
	if result.Block == nil {
		return nil, errors.New("document helper returned no block")
	}
	return documentResult{ID: state.ID, Sequence: state.Through, Block: result.Block}, nil
}

func editDocumentBlock(r *http.Request, tx *sql.Tx, _ string, raw json.RawMessage) (any, error) {
	var edit documentEdit
	if err := decodeInput(raw, &edit); err != nil {
		return nil, err
	}
	blockID := r.PathValue("block")
	switch edit.Operation {
	case "appendSource":
		if edit.Source == nil || edit.Text != nil || (blockID == "" && edit.ExpectedText != nil) {
			return nil, fail(400, "invalid_block_edit", "Provide a source for appendSource and an anchor if using expectedText")
		}
		if err := validateSourceReference(r.Context(), tx, r.PathValue("workspace"), *edit.Source); err != nil {
			return nil, err
		}
	case "replace", "append", "insertAfter":
		if blockID == "" || edit.Text == nil || edit.Source != nil {
			return nil, fail(400, "invalid_block_edit", "Provide a block and text for a text edit")
		}
		if edit.Operation == "replace" && edit.ExpectedText == nil {
			return nil, fail(400, "invalid_block_edit", "Replacing a block requires expectedText")
		}
	default:
		return nil, fail(400, "invalid_block_edit", "Provide a supported block edit")
	}
	state, err := loadDocument(r, tx, 0, true)
	if err != nil {
		return nil, err
	}
	result, err := runDocumentHelper(r.Context(), documentHelperInput{
		Operation: "edit", BlockID: blockID, Updates: state.helperUpdates(), Edit: &edit,
	})
	if err != nil {
		return nil, err
	}
	if result.Block == nil || len(result.Update) == 0 {
		return nil, errors.New("document helper returned no block or update")
	}
	return appendDocumentUpdate(r, tx, state, result.Update, nil, result.Block)
}

func validateSourceReference(ctx context.Context, tx *sql.Tx, ws string, source sourceReference) error {
	if strings.TrimSpace(source.WorkspaceID) == "" || strings.Contains(source.WorkspaceID, "/") ||
		!uuidPattern.MatchString(source.ObjectID) ||
		(source.VersionID != nil && !uuidPattern.MatchString(*source.VersionID)) ||
		(source.BlockID != nil && (!uuidPattern.MatchString(*source.BlockID) || source.VersionID != nil)) ||
		(source.Page != nil && (source.VersionID == nil || *source.Page < 1 || *source.Page > 1<<53-1)) {
		return fail(400, "invalid_source", "Provide valid source IDs and a positive page with a file version")
	}
	if source.WorkspaceID != ws {
		return fail(403, "forbidden", "The source must belong to this workspace")
	}
	if source.VersionID != nil {
		version, err := readFileVersion(ctx, tx, ws, source.ObjectID, *source.VersionID)
		if errors.Is(err, sql.ErrNoRows) {
			return fileNotFound()
		}
		if err != nil {
			return err
		}
		if source.Page != nil {
			mediaType, _, _ := mime.ParseMediaType(version.ContentType)
			if mediaType != "application/pdf" {
				return fail(400, "invalid_source", "Page references require a PDF file version")
			}
		}
		return nil
	}
	if source.BlockID != nil {
		state, err := loadObjectDocument(ctx, tx, ws, source.ObjectID, 0, false)
		if err != nil {
			return err
		}
		_, err = runDocumentHelper(ctx, documentHelperInput{
			Operation: "read", Updates: state.helperUpdates(), BlockID: *source.BlockID,
		})
		return err
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT FROM objects WHERE workspace_id=$1 AND id=$2)", ws, source.ObjectID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return fail(404, "not_found", "Source object not found")
	}
	return nil
}

type documentHelperInput struct {
	Operation string        `json:"operation"`
	Updates   [][]byte      `json:"updates"`
	BlockID   string        `json:"blockId,omitempty"`
	Edit      *documentEdit `json:"edit,omitempty"`
	Update    []byte        `json:"update,omitempty"`
}

type documentHelperOutput struct {
	Update []byte                `json:"update"`
	Block  *documentBlock        `json:"block"`
	Items  []listedDocumentBlock `json:"items"`
	Error  *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func runDocumentHelper(ctx context.Context, input documentHelperInput) (documentHelperOutput, error) {
	var output documentHelperOutput
	path := os.Getenv("KLAC_DOCUMENT_HELPER")
	if path == "" {
		path = filepath.Join("cli", "document.ts")
		if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
			path = filepath.Join("..", path)
		}
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return output, err
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return output, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	bun := os.Getenv("KLAC_BUN_BINARY")
	if bun == "" {
		bun = "bun"
	}
	cmd := exec.CommandContext(ctx, bun, "run", path)
	cmd.Stdin = bytes.NewReader(raw)
	reply, err := cmd.Output()
	if err != nil {
		return output, fmt.Errorf("run document helper (operation %s): %w", input.Operation, err)
	}
	if err := json.Unmarshal(reply, &output); err != nil {
		return output, fmt.Errorf("decode document helper response: %w", err)
	}
	if output.Error != nil {
		switch output.Error.Code {
		case "invalid_document_update", "invalid_block_edit":
			return output, fail(400, output.Error.Code, output.Error.Message)
		case "block_not_found":
			return output, fail(404, output.Error.Code, output.Error.Message)
		case "block_conflict":
			return output, fail(409, output.Error.Code, output.Error.Message)
		default:
			return output, fmt.Errorf("document helper operation %s failed", input.Operation)
		}
	}
	return output, nil
}
