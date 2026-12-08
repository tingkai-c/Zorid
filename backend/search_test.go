package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/lib/pq"
)

func TestWorkspaceSearch(t *testing.T) {
	db := newTestDatabase(t)
	writer, err := provision(context.Background(), db, "a", "agent", "agent", "writer")
	if err != nil {
		t.Fatal(err)
	}
	reader, err := provision(context.Background(), db, "a", "reader", "agent", "reader")
	if err != nil {
		t.Fatal(err)
	}
	other, err := provision(context.Background(), db, "b", "user", "user", "writer")
	if err != nil {
		t.Fatal(err)
	}
	create := func(ws, title, kind string) string {
		t.Helper()
		var id string
		if err := db.QueryRow(`INSERT INTO objects (workspace_id, title, kind)
			VALUES ($1,$2,$3) RETURNING id`, ws, title, kind).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	index := func(ws, id, key, content string, block, version, page any) {
		t.Helper()
		if _, err := db.Exec(`INSERT INTO search_sources
			(workspace_id, object_id, source_key, title, content, block_id, version_id, page)
			SELECT workspace_id, id, $3, title, $4, $5, $6, $7 FROM objects
			WHERE workspace_id=$1 AND id=$2`, ws, id, key, content, block, version, page); err != nil {
			t.Fatal(err)
		}
	}
	exact := create("a", "CS-101", "document")
	workerID := create("a", "作業文件", "document")
	crossID := create("b", "其他工作空間", "document")
	fileID := create("a", "Course manual", "file")
	const blockID = "11111111-1111-4111-8111-111111111111"
	var versionID string
	if err := db.QueryRow(`INSERT INTO file_versions
		(workspace_id,object_id,sequence,filename,content_type,size_bytes,sha256,storage_key)
		VALUES ('a',$1,1,'test','application/pdf',0,repeat('0',64),'test') RETURNING id`, fileID).Scan(&versionID); err != nil {
		t.Fatal(err)
	}
	index("a", exact, "title", "CS-101", nil, nil, nil)
	index("a", workerID, "block:"+blockID, "CS-101 的樹狀索引說明", blockID, nil, nil)
	index("a", fileID, "file:"+versionID+":3", "CS-101: How to recover when the internet connection is lost", nil, versionID, 3)
	index("b", crossID, "title", "CS-101 樹狀索引", nil, nil, nil)

	vector := make([]float32, embeddingDimensions)
	vector[0] = 1
	for _, item := range []struct{ workspace, id, key, profile string }{
		{"a", fileID, "file:" + versionID + ":3", embeddingProfile},
		{"a", workerID, "block:" + blockID, "obsolete-model"},
		{"b", crossID, "title", embeddingProfile},
	} {
		if _, err := db.Exec(`INSERT INTO search_passages
			(workspace_id,object_id,source_key,ordinal,content,embedding,embedding_profile)
			VALUES ($1,$2,$3,0,'Best passage excerpt',$4,$5)`,
			item.workspace, item.id, item.key, pq.Array(vector), item.profile); err != nil {
			t.Fatal(err)
		}
	}
	var failEmbedding atomic.Bool
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failEmbedding.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"profile": embeddingProfile, "vectors": [][]float32{vector}})
	}))
	defer service.Close()
	t.Setenv("ZORID_EMBEDDING_URL", service.URL)
	api := newAPI(db)
	call := func(method, path, token, key string, status int, target any) {
		t.Helper()
		r := httptest.NewRequest(method, "/v1/workspaces/a/search"+path, bytes.NewBufferString("{}"))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Idempotency-Key", key)
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: wanted HTTP %d, got %d: %s", method, path, status, w.Code, w.Body)
		}
		if target != nil {
			if err := json.Unmarshal(w.Body.Bytes(), target); err != nil {
				t.Fatal(err)
			}
		}
	}
	var result searchResult
	query := func(q string) string { return "?q=" + url.QueryEscape(q) }
	call("GET", query("CS-101"), other.Token, "", 403, nil)
	call("GET", query("CS-101"), reader.Token, "", 200, &result)
	if !result.SemanticAvailable || len(result.Items) != 3 || result.Items[0].Source.ObjectID != exact {
		t.Fatalf("expected exact title first with one hit per source: %+v", result)
	}
	call("GET", query("網路斷線如何復原"), reader.Token, "", 200, &result)
	if !result.SemanticAvailable || len(result.Items) != 1 || result.Items[0].Source.ObjectID != fileID ||
		result.Items[0].Source.Page == nil || *result.Items[0].Source.Page != 3 || result.Items[0].Text != "Best passage excerpt" {
		t.Fatalf("expected a cross-language semantic result from the current profile: %+v", result)
	}
	failEmbedding.Store(true)
	call("GET", query("樹狀索引")+"&kind=document", reader.Token, "", 200, &result)
	if result.SemanticAvailable || len(result.Items) != 1 || result.Items[0].Source.BlockID == nil ||
		*result.Items[0].Source.BlockID != blockID || !strings.Contains(result.Items[0].Text, "樹狀索引") {
		t.Fatalf("expected Chinese substring fallback in this workspace: %+v", result)
	}

	_, err = db.Exec(`INSERT INTO file_extraction_jobs (workspace_id, object_id, version_id, state, last_error)
		VALUES ('a',$1,$2,'failed','Extraction failed')`, fileID, versionID)
	if err != nil {
		t.Fatal(err)
	}
	var jobs searchJobPage
	call("GET", "/jobs", reader.Token, "", 200, &jobs)
	if len(jobs.Items) != 4 {
		t.Fatalf("expected all four jobs in the authorized workspace: %+v", jobs)
	}
	fileRetry := "/jobs/file:" + fileID + ":" + versionID + "/retry"
	call("POST", fileRetry, reader.Token, "retry", 403, nil)
	var job searchJob
	call("POST", fileRetry, writer.Token, "retry", 200, &job)
	if job.State != "pending" || job.Kind != "file" || job.LastError != nil || job.Attempts != 0 {
		t.Fatalf("bad retry state: %+v", job)
	}
	call("POST", fileRetry, writer.Token, "retry", 200, nil)
	call("POST", fileRetry, writer.Token, "new-retry", 409, nil)
}
