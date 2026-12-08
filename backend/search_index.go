package main

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"time"

	"github.com/lib/pq"
)

type searchIndexJob struct {
	workspace string
	objectID  string
	versionID string
	lease     string
	attempts  int
}

func (job searchIndexJob) file() bool { return job.versionID != "" }

type searchIndexSource struct {
	key      string
	block    string
	page     int
	content  string
	passages []searchPassage
}

type searchIndexer struct {
	db      *sql.DB
	files   fileStorage
	extract string
	embed   func(context.Context, string, []string) ([][]float32, error)
}

func (indexer searchIndexer) run(ctx context.Context) {
	nextFile := false
	for ctx.Err() == nil {
		processed, err := indexer.processNext(ctx, nextFile)
		nextFile = !nextFile
		if err != nil && ctx.Err() == nil {
			log.Printf("search worker: %v", err)
		}
		if processed && err == nil {
			continue
		}
		select {
		case <-ctx.Done():
		case <-time.After(time.Second):
		}
	}
}

func (indexer searchIndexer) processNext(ctx context.Context, preferFile bool) (bool, error) {
	job, err := indexer.claim(ctx, preferFile)
	if errors.Is(err, sql.ErrNoRows) {
		job, err = indexer.claim(ctx, !preferFile)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	workCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	sources, sourceErr := indexer.collectSources(workCtx, job)
	var embedErr error
	if len(sources) != 0 {
		embedErr = indexer.populateEmbeddings(workCtx, job.workspace, sources)
	}
	if ctx.Err() != nil {
		return true, ctx.Err()
	}
	finishCtx, finishCancel := context.WithTimeout(ctx, 10*time.Second)
	defer finishCancel()
	return true, indexer.finish(finishCtx, job, sources, sourceErr, embedErr)
}

func (indexer searchIndexer) claim(ctx context.Context, file bool) (searchIndexJob, error) {
	var job searchIndexJob
	if file {
		err := indexer.db.QueryRowContext(ctx, `WITH candidate AS (
			SELECT workspace_id,object_id,version_id FROM file_extraction_jobs
			WHERE (state IN ('pending','failed') AND available_at<=now())
				OR (state='running' AND lease_until<=now())
			ORDER BY available_at,updated_at,workspace_id,object_id,version_id LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE file_extraction_jobs AS job SET state='running',updated_at=now(),
			attempts=job.attempts+1,lease=gen_random_uuid(),lease_until=now()+interval '2 minutes'
		FROM candidate WHERE (job.workspace_id,job.object_id,job.version_id) =
			(candidate.workspace_id,candidate.object_id,candidate.version_id)
		RETURNING job.workspace_id,job.object_id,job.version_id,job.lease,job.attempts`).
			Scan(&job.workspace, &job.objectID, &job.versionID, &job.lease, &job.attempts)
		return job, err
	}
	err := indexer.db.QueryRowContext(ctx, `WITH candidate AS (
		SELECT workspace_id,object_id FROM search_jobs
		WHERE (state IN ('pending','failed') AND available_at<=now())
			OR (state='running' AND lease_until<=now())
		ORDER BY available_at,updated_at,workspace_id,object_id LIMIT 1 FOR UPDATE SKIP LOCKED
	)
	UPDATE search_jobs AS job SET state='running',updated_at=now(),
		attempts=job.attempts+1,lease=gen_random_uuid(),lease_until=now()+interval '2 minutes'
	FROM candidate WHERE (job.workspace_id,job.object_id) = (candidate.workspace_id,candidate.object_id)
	RETURNING job.workspace_id,job.object_id,job.lease,job.attempts`).
		Scan(&job.workspace, &job.objectID, &job.lease, &job.attempts)
	return job, err
}

func (indexer searchIndexer) finish(ctx context.Context, job searchIndexJob, sources []searchIndexSource, sourceErr, embedErr error) error {
	tx, err := indexer.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var title string
	err = tx.QueryRowContext(ctx, `SELECT title FROM objects WHERE workspace_id=$1 AND id=$2 FOR SHARE`, job.workspace, job.objectID).Scan(&title)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	status := "completed"
	lastError := ""
	delay := 0
	if failure := errors.Join(sourceErr, embedErr); failure != nil {
		status = "failed"
		lastError = failure.Error()
		delay = min(1<<min(job.attempts, 8), 300)
	}
	var result sql.Result
	if job.file() {
		result, err = tx.ExecContext(ctx, `UPDATE file_extraction_jobs SET
			state=$5,last_error=NULLIF($6,''),available_at=now()+$7*interval '1 second',updated_at=now(),
			lease=NULL,lease_until=NULL,completed_at=CASE WHEN $5='completed' THEN now() END
			WHERE workspace_id=$1 AND object_id=$2 AND lease=$3 AND version_id=$4 AND state='running'`,
			job.workspace, job.objectID, job.lease, job.versionID, status, lastError, delay)
	} else {
		result, err = tx.ExecContext(ctx, `UPDATE search_jobs SET
			state=$4,last_error=NULLIF($5,''),available_at=now()+$6*interval '1 second',updated_at=now(),
			lease=NULL,lease_until=NULL
			WHERE workspace_id=$1 AND object_id=$2 AND lease=$3 AND state='running'`,
			job.workspace, job.objectID, job.lease, status, lastError, delay)
	}
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil || count == 0 {
		return err
	}

	if sourceErr == nil || len(sources) != 0 {
		var version any
		if job.file() {
			version = job.versionID
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM search_sources WHERE workspace_id=$1 AND object_id=$2
			AND version_id IS NOT DISTINCT FROM $3::uuid AND ($4 OR source_key='title')`,
			job.workspace, job.objectID, version, sourceErr == nil)
		if err != nil {
			return err
		}
		for _, source := range sources {
			profile := ""
			var embedding []float32
			for _, passage := range source.passages {
				if passage.vector != nil {
					embedding = passage.vector
					profile = embeddingProfile
					break
				}
			}
			_, err = tx.ExecContext(ctx, `INSERT INTO search_sources
				(workspace_id,object_id,source_key,block_id,version_id,page,title,content,embedding,embedding_profile)
				VALUES($1,$2,$3,NULLIF($4,'')::uuid,$5,NULLIF($6,0),$7,$8,$9,$10)`,
				job.workspace, job.objectID, source.key, source.block, version,
				source.page, title, source.content, pq.Array(embedding), profile)
			if err != nil {
				return err
			}
			for ordinal, passage := range source.passages {
				if passage.vector == nil {
					continue
				}
				_, err = tx.ExecContext(ctx, `INSERT INTO search_passages
					(workspace_id,object_id,source_key,ordinal,content,embedding,embedding_profile) VALUES($1,$2,$3,$4,$5,$6,$7)`,
					job.workspace, job.objectID, source.key, ordinal, passage.text, pq.Array(passage.vector), embeddingProfile)
				if err != nil {
					return err
				}
			}
		}
	}
	return tx.Commit()
}

func rebuildSearchIndex(ctx context.Context, db *sql.DB, workspace string) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if workspace != "" {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM workspaces WHERE id=$1)", workspace).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return errors.New("workspace not found")
		}
	}
	// Hold the same job locks as publishing workers before clearing the index.
	// Change their leases so outstanding work cannot republish a pre-rebuild snapshot.
	statements := []string{
		`INSERT INTO search_jobs (workspace_id,object_id)
			SELECT workspace_id,id FROM objects WHERE ($1='' OR workspace_id=$1)
			ORDER BY workspace_id,id
			ON CONFLICT (workspace_id,object_id) DO UPDATE SET revision=search_jobs.revision+1,
			state='pending', attempts=0, available_at=now(), last_error=NULL, updated_at=now(), lease=NULL, lease_until=NULL`,
		`INSERT INTO file_extraction_jobs (workspace_id,object_id,version_id)
			SELECT workspace_id,object_id,id FROM file_versions WHERE ($1='' OR workspace_id=$1)
			ORDER BY workspace_id,object_id,id
			ON CONFLICT (workspace_id,object_id,version_id) DO UPDATE SET
			state='pending', attempts=0, available_at=now(), last_error=NULL, updated_at=now(),
			lease=NULL, lease_until=NULL, completed_at=NULL`,
		`DELETE FROM search_sources WHERE ($1='' OR workspace_id=$1)`,
		`DELETE FROM search_embedding_cache WHERE ($1='' OR workspace_id=$1)`,
	}
	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement, workspace); err != nil {
			return err
		}
	}
	return tx.Commit()
}
