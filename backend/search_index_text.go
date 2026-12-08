package main

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"
)

func (indexer searchIndexer) collectSources(ctx context.Context, job searchIndexJob) ([]searchIndexSource, error) {
	if job.file() {
		return indexer.collectPDF(ctx, job)
	}
	tx, err := indexer.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var title string
	if err := tx.QueryRowContext(ctx, `SELECT title FROM objects WHERE workspace_id=$1 AND id=$2`, job.workspace, job.objectID).Scan(&title); err != nil {
		return nil, err
	}
	document, err := loadObjectDocument(ctx, tx, job.workspace, job.objectID, 0, false)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	sources := []searchIndexSource{{key: "title", content: indexText(title)}}
	if document.Through == 0 {
		return sources, nil
	}
	blocks, err := runDocumentHelper(ctx, documentHelperInput{Operation: "index", Updates: document.helperUpdates()})
	if err != nil {
		return sources, fmt.Errorf("index document: %w", err)
	}
	if blocks.Items == nil {
		return sources, errors.New("document helper returned no search block list")
	}
	seen := make(map[string]bool)
	for _, block := range blocks.Items {
		if text := indexText(block.Text); text != "" && uuidPattern.MatchString(block.ID) && !seen[block.ID] {
			seen[block.ID] = true
			sources = append(sources, searchIndexSource{key: "block:" + block.ID, block: block.ID, content: text})
		}
	}
	return sources, nil
}

func indexText(text string) string {
	text = strings.ToValidUTF8(text, "�")
	text = strings.ReplaceAll(text, "\x00", "")
	return strings.TrimSpace(text)
}

func (indexer searchIndexer) collectPDF(ctx context.Context, job searchIndexJob) ([]searchIndexSource, error) {
	var path, mediaType string
	var size int64
	err := indexer.db.QueryRowContext(ctx, `SELECT storage_key,content_type,size_bytes FROM file_versions
		WHERE workspace_id=$1 AND object_id=$2 AND id=$3`, job.workspace, job.objectID, job.versionID).
		Scan(&path, &mediaType, &size)
	if err != nil {
		return nil, err
	}
	executable := indexer.extract
	if !strings.EqualFold(strings.TrimSpace(strings.SplitN(mediaType, ";", 2)[0]), "application/pdf") {
		return nil, nil
	}
	if executable == "" {
		executable = "pdftotext"
	}
	if indexer.files == nil {
		return nil, errors.New("PDF extraction unavailable because file storage is not configured")
	}
	if size > fileUploadLimit {
		return nil, errors.New("PDF exceeds the extraction size limit")
	}
	tmp, err := os.CreateTemp("", "zorid-search-pdf-*.pdf")
	if err != nil {
		return nil, errors.New("unable to stage PDF")
	}
	defer os.Remove(tmp.Name())
	body, err := indexer.files.Open(ctx, path)
	if err != nil {
		tmp.Close()
		return nil, errors.New("unable to open PDF from object storage")
	}
	written, readErr := io.Copy(tmp, io.LimitReader(body, size+1))
	body.Close()
	closeErr := tmp.Close()
	if readErr != nil || closeErr != nil || written != size {
		return nil, errors.New("unable to stage the complete PDF from object storage")
	}

	extractCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	var output pdfTextBuffer
	cmd := exec.CommandContext(extractCtx, executable, "-layout", "-enc", "UTF-8", tmp.Name(), "-")
	cmd.Stdout = &output
	err = cmd.Run()
	if output.full {
		return nil, errors.New("PDF text exceeds the extraction size limit")
	}
	if extractCtx.Err() != nil {
		return nil, errors.New("PDF text extraction timed out")
	}
	if err != nil {
		return nil, errors.New("PDF text extraction failed")
	}

	pages := strings.Split(output.bytes.String(), "\f")
	sources := make([]searchIndexSource, 0, len(pages))
	for at, page := range pages {
		if text := indexText(page); text != "" {
			number := at + 1
			sources = append(sources, searchIndexSource{
				key: fmt.Sprintf("file:%s:%d", job.versionID, number), page: number, content: text,
			})
		}
	}
	return sources, nil
}

type pdfTextBuffer struct {
	bytes bytes.Buffer
	full  bool
}

func (buffer *pdfTextBuffer) Write(p []byte) (int, error) {
	if buffer.bytes.Len()+len(p) > 8<<20 {
		buffer.full = true
		return 0, errors.New("PDF extracted text exceeds 8 MiB")
	}
	return buffer.bytes.Write(p)
}
