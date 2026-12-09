package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type commentAnchor struct {
	Start string `json:"start"`
	End   string `json:"end"`
	Quote string `json:"quote"`
}

type comment struct {
	ID        string    `json:"id"`
	AuthorID  string    `json:"authorId"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
}

type commentThread struct {
	ID       string         `json:"id"`
	Anchor   *commentAnchor `json:"anchor,omitempty"`
	Comments []comment      `json:"comments"`
}

func registerCommentRoutes(mux *http.ServeMux, db *sql.DB, base string) {
	path := base + "/objects/{id}/comment-threads"
	registerEndpoint(mux, db, "GET "+path, false, 200, listCommentThreads)
	registerEndpoint(mux, db, "POST "+path, true, 201, createCommentThread)
	registerEndpoint(mux, db, "POST "+path+"/{thread}/replies", true, 201, replyToCommentThread)
}

func listCommentThreads(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
	if _, err := commentObjectKind(r, tx); err != nil {
		return nil, err
	}
	threads, err := readCommentThreads(r, tx, "")
	return struct {
		Threads []commentThread `json:"threads"`
	}{threads}, err
}

func createCommentThread(r *http.Request, tx *sql.Tx, actor string, raw json.RawMessage) (any, error) {
	var input struct {
		Body   string         `json:"body"`
		Anchor *commentAnchor `json:"anchor,omitempty"`
	}
	if err := decodeInput(raw, &input); err != nil {
		return nil, err
	}
	body, err := normalizeCommentBody(input.Body)
	if err != nil {
		return nil, err
	}
	kind, err := commentObjectKind(r, tx)
	if err != nil {
		return nil, err
	}
	var anchor any
	if a := input.Anchor; a != nil {
		if kind == "file" || !validTitle(a.Start) || len(a.Start) > 1024 ||
			!validTitle(a.End) || len(a.End) > 1024 || !validTitle(a.Quote) || len(a.Quote) > 48<<10 {
			return nil, fail(400, "invalid_comment_anchor", "Provide a valid text anchor for an editable page")
		}
		encoded, err := json.Marshal(a)
		if err != nil {
			return nil, err
		}
		anchor = string(encoded)
	}
	var thread string
	err = tx.QueryRowContext(r.Context(), `
		INSERT INTO comment_threads (workspace_id, object_id, anchor)
		VALUES ($1, $2, $3) RETURNING id`, r.PathValue("workspace"), r.PathValue("id"), anchor).Scan(&thread)
	if err != nil {
		return nil, err
	}
	return addComment(r, tx, actor, thread, body)
}

func commentObjectKind(r *http.Request, tx *sql.Tx) (string, error) {
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		return "", fail(404, "not_found", "Object not found")
	}
	var kind string
	err := tx.QueryRowContext(r.Context(), "SELECT kind FROM objects WHERE workspace_id=$1 AND id=$2",
		r.PathValue("workspace"), id).Scan(&kind)
	if errors.Is(err, sql.ErrNoRows) {
		err = fail(404, "not_found", "Object not found")
	}
	return kind, err
}

func replyToCommentThread(r *http.Request, tx *sql.Tx, actor string, raw json.RawMessage) (any, error) {
	var input struct {
		Body string `json:"body"`
	}
	if err := decodeInput(raw, &input); err != nil {
		return nil, err
	}
	body, err := normalizeCommentBody(input.Body)
	if err != nil {
		return nil, err
	}
	id, thread := r.PathValue("id"), r.PathValue("thread")
	if !uuidPattern.MatchString(id) || !uuidPattern.MatchString(thread) {
		return nil, fail(404, "not_found", "Comment thread not found")
	}
	err = tx.QueryRowContext(r.Context(), `
		SELECT id FROM comment_threads
		WHERE workspace_id=$1 AND object_id=$2 AND id=$3 FOR UPDATE`, r.PathValue("workspace"), id, thread).Scan(&thread)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fail(404, "not_found", "Comment thread not found")
	}
	if err != nil {
		return nil, err
	}
	return addComment(r, tx, actor, thread, body)
}

func normalizeCommentBody(body string) (string, error) {
	body = strings.TrimSpace(body)
	if !validTitle(body) || len(body) > 16<<10 {
		return "", fail(400, "invalid_comment_body", "Provide a nonempty comment of at most 16 KiB")
	}
	return body, nil
}

func addComment(r *http.Request, tx *sql.Tx, actor, thread, body string) (any, error) {
	_, err := tx.ExecContext(r.Context(), `
		INSERT INTO comments (workspace_id, object_id, thread_id, author_id, body)
		VALUES ($1, $2, $3, $4, $5)`, r.PathValue("workspace"), r.PathValue("id"), thread, actor, body)
	if err != nil {
		return nil, err
	}
	threads, err := readCommentThreads(r, tx, thread)
	if err != nil {
		return nil, err
	}
	if len(threads) == 0 {
		return nil, fmt.Errorf("comment thread %s missing after insert", thread)
	}
	return threads[0], nil
}

func readCommentThreads(r *http.Request, tx *sql.Tx, thread string) ([]commentThread, error) {
	query := `
		SELECT t.id, t.anchor, c.id, c.author_id, c.body, c.created_at
		FROM comment_threads t JOIN comments c
			ON (c.workspace_id, c.object_id, c.thread_id) = (t.workspace_id, t.object_id, t.id)
		WHERE t.workspace_id=$1 AND t.object_id=$2`
	args := []any{r.PathValue("workspace"), r.PathValue("id")}
	if thread != "" {
		query += " AND t.id=$3"
		args = append(args, thread)
	}
	rows, err := tx.QueryContext(r.Context(), query+" ORDER BY t.sequence, c.sequence", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	threads := []commentThread{}
	for rows.Next() {
		var id string
		var encoded []byte
		var entry comment
		if err := rows.Scan(&id, &encoded, &entry.ID, &entry.AuthorID, &entry.Body, &entry.CreatedAt); err != nil {
			return nil, err
		}
		last := len(threads) - 1
		if last < 0 || threads[last].ID != id {
			var anchor *commentAnchor
			if encoded != nil {
				if err := json.Unmarshal(encoded, &anchor); err != nil {
					return nil, err
				}
			}
			threads = append(threads, commentThread{ID: id, Anchor: anchor})
			last++
		}
		threads[last].Comments = append(threads[last].Comments, entry)
	}
	return threads, rows.Err()
}
