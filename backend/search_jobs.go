package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type searchJob struct {
	ID          string    `json:"id"`
	ObjectID    string    `json:"objectId"`
	VersionID   *string   `json:"versionId,omitempty"`
	Kind        string    `json:"kind"`
	Title       string    `json:"title"`
	State       string    `json:"state"`
	Attempts    int       `json:"attempts"`
	AvailableAt time.Time `json:"availableAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
	LastError   *string   `json:"lastError,omitempty"`
}

type searchJobPage struct {
	Items      []searchJob `json:"items"`
	NextOffset *int        `json:"nextOffset"`
}

const searchJobRows = `
	SELECT 'document:' || j.object_id AS id, j.object_id, NULL::uuid AS version_id,
		'document' AS kind, o.title, j.state, j.attempts, j.available_at, j.updated_at, j.last_error
	FROM search_jobs j JOIN objects o ON o.workspace_id = j.workspace_id AND o.id = j.object_id
	WHERE j.workspace_id = $1
	UNION ALL
	SELECT 'file:' || j.object_id || ':' || j.version_id, j.object_id, j.version_id,
		'file', o.title, j.state, j.attempts, j.available_at, j.updated_at, j.last_error
	FROM file_extraction_jobs j JOIN objects o ON o.workspace_id = j.workspace_id AND o.id = j.object_id
	WHERE j.workspace_id = $1`

func scanSearchJob(row interface{ Scan(...any) error }) (searchJob, error) {
	var job searchJob
	err := row.Scan(&job.ID, &job.ObjectID, &job.VersionID, &job.Kind, &job.Title,
		&job.State, &job.Attempts, &job.AvailableAt, &job.UpdatedAt, &job.LastError)
	return job, err
}

func listSearchJobs(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
	params := r.URL.Query()
	limit, err := searchLimit(params.Get("limit"))
	if err != nil {
		return nil, err
	}
	var offset int64
	if value := params.Get("offset"); value != "" {
		offset, err = strconv.ParseInt(value, 10, 32)
		if err != nil || offset < 0 {
			return nil, fail(400, "invalid_search", "Offset must be a nonnegative 32-bit integer")
		}
	}
	rows, err := tx.QueryContext(r.Context(), searchJobRows+`
		ORDER BY updated_at DESC, id LIMIT $2 OFFSET $3`, r.PathValue("workspace"), limit+1, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	page := searchJobPage{Items: make([]searchJob, 0, limit)}
	for rows.Next() {
		job, err := scanSearchJob(rows)
		if err != nil {
			return nil, err
		}
		if len(page.Items) == limit {
			next := int(offset) + limit
			page.NextOffset = &next
			break
		}
		page.Items = append(page.Items, job)
	}
	return page, rows.Err()
}

func retrySearchJob(r *http.Request, tx *sql.Tx, _ string, raw json.RawMessage) (any, error) {
	if err := decodeInput(raw, &struct{}{}); err != nil {
		return nil, err
	}
	workspace, id := r.PathValue("workspace"), r.PathValue("id")
	parts := strings.Split(id, ":")
	notFound := func() error { return fail(404, "not_found", "Search job not found") }
	if len(parts) < 2 || !uuidPattern.MatchString(parts[1]) {
		return nil, notFound()
	}
	const reset = ` SET state = 'pending', attempts = 0, available_at = now(),
		lease = NULL, lease_until = NULL, last_error = NULL, updated_at = now()
		WHERE workspace_id = $1 AND object_id = $2 AND state IN ('failed', 'completed')`
	ctx := r.Context()
	var result sql.Result
	var err error
	switch {
	case parts[0] == "document" && len(parts) == 2:
		result, err = tx.ExecContext(ctx, "UPDATE search_jobs"+reset, workspace, parts[1])
	case parts[0] == "file" && len(parts) == 3 && uuidPattern.MatchString(parts[2]):
		result, err = tx.ExecContext(ctx, "UPDATE file_extraction_jobs"+reset+" AND version_id = $3",
			workspace, parts[1], parts[2])
	default:
		return nil, notFound()
	}
	if err != nil {
		return nil, err
	}
	job, err := scanSearchJob(tx.QueryRowContext(ctx,
		"SELECT * FROM ("+searchJobRows+") jobs WHERE id = $2", workspace, strings.ToLower(id)))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, notFound()
	}
	if err != nil {
		return nil, err
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return nil, err
	}
	if updated == 0 {
		return nil, fail(409, "job_active", "The search job is already pending or running")
	}
	return job, nil
}
