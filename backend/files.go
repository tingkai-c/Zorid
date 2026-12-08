package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const fileUploadLimit = 32 << 20

type fileStorage interface {
	Put(context.Context, string, io.ReadSeeker, int64) error
	Open(context.Context, string) (io.ReadCloser, error)
}

type fileVersion struct {
	ID          string    `json:"id"`
	Filename    string    `json:"filename"`
	ContentType string    `json:"contentType"`
	Size        int64     `json:"size"`
	SHA256      string    `json:"sha256"`
	Sequence    int64     `json:"sequence"`
	CreatedAt   time.Time `json:"createdAt"`
	storageKey  string
}

type fileObject struct {
	object
	CurrentVersion *fileVersion `json:"currentVersion"`
}

func fileHeader(headers http.Header, name string) string {
	if value := headers.Get("X-Zorid-" + name); value != "" {
		return value
	}
	return headers.Get("X-Klac-" + name)
}

func registerFileRoutes(mux *http.ServeMux, db *sql.DB, base string, storage fileStorage) {
	files := base + "/files"
	registerEndpoint(mux, db, "GET "+files+"/{id}", false, 200, getFile)
	registerEndpoint(mux, db, "GET "+files+"/{id}/versions", false, 200, listFileVersions)
	registerFileUpload(mux, db, "POST "+files, storage)
	registerFileUpload(mux, db, "POST "+files+"/{id}/versions", storage)
	registerFileDownload(mux, db, "GET "+files+"/{id}/content", storage)
	registerFileDownload(mux, db, "GET "+files+"/{id}/versions/{version}/content", storage)
}

type fileUpload struct {
	*os.File    `json:"-"`
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
	SHA256      string `json:"sha256"`
}

func registerFileUpload(mux *http.ServeMux, db *sql.DB, pattern string, storage fileStorage) {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, fileUploadLimit)
		var upload fileUpload
		response, err := runEndpointWithInput(r, db, true,
			func(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
				if storage == nil {
					return nil, fail(503, "file_storage_unavailable", "File storage is unavailable")
				}
				return publishFile(r, tx, storage, upload)
			},
			func() (json.RawMessage, error) {
				var err error
				upload, err = stageFileUpload(r)
				if err != nil {
					return nil, err
				}
				return json.Marshal(upload)
			},
		)
		if upload.File != nil {
			upload.File.Close()
			os.Remove(upload.File.Name())
		}
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSONResponse(w, http.StatusCreated, response)
	})
}

func stageFileUpload(r *http.Request) (fileUpload, error) {
	var upload fileUpload
	name, err := url.PathUnescape(fileHeader(r.Header, "Filename"))
	if err != nil || !utf8.ValidString(name) || !validTitle(name) || len(name) > 255 ||
		name == "." || name == ".." || strings.ContainsAny(name, "/\\") || strings.ContainsFunc(name, unicode.IsControl) {
		return upload, fail(400, "invalid_filename", "Provide a valid filename")
	}
	upload.Filename = name
	contentType := r.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	mediaType, params, err := mime.ParseMediaType(contentType)
	if err != nil || !strings.Contains(mediaType, "/") {
		return upload, fail(400, "invalid_content_type", "Provide a valid media type")
	}
	upload.ContentType = mime.FormatMediaType(mediaType, params)
	digest := strings.ToLower(fileHeader(r.Header, "SHA256"))
	if decoded, err := hex.DecodeString(digest); err != nil || len(decoded) != sha256.Size {
		return upload, fail(400, "invalid_checksum", "Provide a hexadecimal SHA-256 digest")
	}
	upload.File, err = os.CreateTemp("", "zorid-file-*")
	if err != nil {
		return upload, err
	}
	hash := sha256.New()
	upload.Size, err = io.Copy(io.MultiWriter(upload.File, hash), r.Body)
	if err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			return upload, fail(413, "file_too_large", "File exceeds 32 MiB")
		}
		return upload, fail(400, "incomplete_upload", "Unable to read the complete upload")
	}
	if r.ContentLength >= 0 && upload.Size != r.ContentLength {
		return upload, fail(400, "incomplete_upload", "Unable to read the complete upload")
	}
	upload.SHA256 = hex.EncodeToString(hash.Sum(nil))
	if upload.SHA256 != digest {
		return upload, fail(400, "checksum_mismatch", "Uploaded bytes do not match the SHA-256 digest")
	}
	_, err = upload.File.Seek(0, io.SeekStart)
	return upload, err
}

func fileNotFound() error {
	return fail(404, "not_found", "File or version not found")
}

func readFileObject(ctx context.Context, tx *sql.Tx, workspace, id string, lock bool) (fileObject, error) {
	var result fileObject
	if !uuidPattern.MatchString(id) {
		return result, fileNotFound()
	}
	query := `SELECT id,workspace_id,title,version FROM objects WHERE workspace_id=$1 AND id=$2 AND kind='file'`
	if lock {
		query += " FOR NO KEY UPDATE"
	}
	err := tx.QueryRowContext(ctx, query, workspace, id).Scan(&result.ID, &result.WorkspaceID, &result.Title, &result.Version)
	if errors.Is(err, sql.ErrNoRows) {
		return result, fileNotFound()
	}
	return result, err
}

const fileVersionColumns = "id,filename,content_type,size_bytes,sha256,sequence,created_at,storage_key"

func scanFileVersion(row interface{ Scan(...any) error }) (*fileVersion, error) {
	v := new(fileVersion)
	err := row.Scan(&v.ID, &v.Filename, &v.ContentType, &v.Size, &v.SHA256, &v.Sequence, &v.CreatedAt, &v.storageKey)
	return v, err
}

func readFileVersion(ctx context.Context, tx *sql.Tx, workspace, objectID, versionID string) (*fileVersion, error) {
	query := "SELECT " + fileVersionColumns + " FROM file_versions WHERE workspace_id=$1 AND object_id=$2"
	if versionID == "" {
		return scanFileVersion(tx.QueryRowContext(ctx, query+" ORDER BY sequence DESC LIMIT 1", workspace, objectID))
	}
	if !uuidPattern.MatchString(versionID) {
		return nil, fileNotFound()
	}
	return scanFileVersion(tx.QueryRowContext(ctx, query+" AND id=$3", workspace, objectID, versionID))
}

func getFile(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
	ctx, ws, id := r.Context(), r.PathValue("workspace"), r.PathValue("id")
	result, err := readFileObject(ctx, tx, ws, id, false)
	if err != nil {
		return nil, err
	}
	result.CurrentVersion, err = readFileVersion(ctx, tx, ws, id, "")
	if errors.Is(err, sql.ErrNoRows) {
		result.CurrentVersion = nil
		err = nil
	}
	return result, err
}

func listFileVersions(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
	ctx, ws, id := r.Context(), r.PathValue("workspace"), r.PathValue("id")
	if _, err := readFileObject(ctx, tx, ws, id, false); err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+fileVersionColumns+" FROM file_versions WHERE workspace_id=$1 AND object_id=$2 ORDER BY sequence DESC", ws, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]*fileVersion, 0)
	for rows.Next() {
		v, err := scanFileVersion(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, v)
	}
	return map[string]any{"items": items}, rows.Err()
}

func publishFile(r *http.Request, tx *sql.Tx, storage fileStorage, upload fileUpload) (fileObject, error) {
	ctx, ws, id := r.Context(), r.PathValue("workspace"), r.PathValue("id")
	var result fileObject
	var err error
	if id == "" {
		result.WorkspaceID, result.Title = ws, upload.Filename
		err = tx.QueryRowContext(ctx, "INSERT INTO objects(workspace_id,title,kind) VALUES($1,$2,'file') RETURNING id,version", ws, upload.Filename).Scan(&result.ID, &result.Version)
	} else {
		result, err = readFileObject(ctx, tx, ws, id, true)
	}
	if err != nil {
		return result, err
	}
	key := fileObjectKey(ws, upload.SHA256)
	// A failed database commit can leave an unreferenced blob. A retry can safely reuse it.
	if err := storage.Put(ctx, key, upload.File, upload.Size); err != nil {
		return result, err
	}
	result.CurrentVersion, err = scanFileVersion(tx.QueryRowContext(ctx, `
		INSERT INTO file_versions(workspace_id,object_id,sequence,filename,content_type,size_bytes,sha256,storage_key)
		SELECT $1,$2,COALESCE(MAX(sequence),0)+1,$3,$4,$5,$6,$7 FROM file_versions WHERE workspace_id=$1 AND object_id=$2
		RETURNING `+fileVersionColumns, ws, result.ID, upload.Filename, upload.ContentType, upload.Size, upload.SHA256, key))
	if err != nil {
		return result, err
	}
	if id != "" {
		if err := tx.QueryRowContext(ctx, "UPDATE objects SET version=version+1 WHERE workspace_id=$1 AND id=$2 RETURNING version", ws, id).Scan(&result.Version); err != nil {
			return result, err
		}
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO file_extraction_jobs(workspace_id,object_id,version_id) VALUES($1,$2,$3)", ws, result.ID, result.CurrentVersion.ID)
	return result, err
}

func registerFileDownload(mux *http.ServeMux, db *sql.DB, pattern string, storage fileStorage) {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		v, err := authorizedDownload(r, db)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		if storage == nil {
			writeAPIError(w, fail(503, "file_storage_unavailable", "File storage is unavailable"))
			return
		}
		content, err := storage.Open(r.Context(), v.storageKey)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		defer content.Close()
		w.Header().Set("Content-Type", v.ContentType)
		w.Header().Set("Content-Length", strconv.FormatInt(v.Size, 10))
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": v.Filename}))
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Zorid-SHA256", v.SHA256)
		w.Header().Set("X-Klac-SHA256", v.SHA256)
		w.Header().Set("Cache-Control", "private, no-store")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			if _, err := io.CopyN(w, content, v.Size); err != nil {
				log.Printf("file download %s: %v", v.ID, err)
			}
		}
	})
}

func authorizedDownload(r *http.Request, db *sql.DB) (*fileVersion, error) {
	ctx, ws, id := r.Context(), r.PathValue("workspace"), r.PathValue("id")
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = authorize(ctx, tx, r.Header.Get("Authorization"), ws, false); err != nil {
		return nil, err
	}
	if !uuidPattern.MatchString(id) {
		return nil, fileNotFound()
	}
	v, err := readFileVersion(ctx, tx, ws, id, r.PathValue("version"))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fileNotFound()
	}
	if err != nil {
		return nil, err
	}
	return v, tx.Commit()
}
