package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
)

type testFileStorage struct {
	mu       sync.Mutex
	contents map[string][]byte
	failPut  bool
	puts     int
}

func (s *testFileStorage) Put(_ context.Context, key string, body io.ReadSeeker, _ int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.puts++
	if s.failPut {
		return errors.New("storage unavailable")
	}
	data, err := io.ReadAll(body)
	if err == nil {
		s.contents[key] = data
	}
	return err
}

func (s *testFileStorage) Open(_ context.Context, key string) (io.ReadCloser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, ok := s.contents[key]
	if !ok {
		return nil, errors.New("object missing")
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func TestFileHeaderCompatibility(t *testing.T) {
	headers := make(http.Header)
	headers.Set("X-Klac-Filename", "legacy.pdf")
	if got := fileHeader(headers, "Filename"); got != "legacy.pdf" {
		t.Errorf("legacy filename = %q", got)
	}
	headers.Set("X-Zorid-Filename", "current.pdf")
	if got := fileHeader(headers, "Filename"); got != "current.pdf" {
		t.Errorf("preferred filename = %q", got)
	}
}

func TestFilePublication(t *testing.T) {
	db := newTestDatabase(t)
	token := func(workspace, actor, role string) string {
		t.Helper()
		c, err := provision(context.Background(), db, workspace, actor, "user", role)
		if err != nil {
			t.Fatal(err)
		}
		return c.Token
	}
	writer := token("files", "writer", "writer")
	reader := token("files", "reader", "reader")
	outsider := token("outside", "outsider", "writer")
	store := &testFileStorage{contents: make(map[string][]byte)}
	api := newAPI(db, store)
	base := "/v1/workspaces/files/files"
	first := []byte{0, 255, 17}
	second := []byte("%PDF-1.7\nnext version")
	digest := func(data []byte) string { return fmt.Sprintf("%x", sha256.Sum256(data)) }
	upload := func(path, actor, key, checksum string, content []byte, length int64) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", path, bytes.NewReader(content))
		r.ContentLength = length
		r.Header.Set("Authorization", "Bearer "+actor)
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("X-Zorid-Filename", url.PathEscape("檔案.bin"))
		r.Header.Set("X-Zorid-SHA256", checksum)
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		return w
	}
	get := func(path, actor string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Authorization", "Bearer "+actor)
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		return w
	}
	expect := func(w *httptest.ResponseRecorder, status int) {
		t.Helper()
		if w.Code != status {
			t.Fatalf("wanted %d, got %d: %s", status, w.Code, w.Body)
		}
	}
	readFile := func(w *httptest.ResponseRecorder) fileObject {
		t.Helper()
		var result fileObject
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || result.CurrentVersion == nil {
			t.Fatalf("invalid file response: %s (%v)", w.Body, err)
		}
		return result
	}
	assertCount := func(table string, expected int) {
		t.Helper()
		var count int
		if err := db.QueryRow("SELECT count(*) FROM " + table).Scan(&count); err != nil || count != expected {
			t.Fatalf("%s count = %d, expected %d (%v)", table, count, expected, err)
		}
	}
	expect(upload(base, reader, "create", digest(first), first, int64(len(first))), 403)
	expect(upload(base, writer, "create", digest(first), first[:1], int64(len(first))), 400)
	expect(upload(base, writer, "create", digest(second), first, int64(len(first))), 400)
	store.failPut = true
	expect(upload(base, writer, "create", digest(first), first, int64(len(first))), 500)
	assertCount("objects", 0)
	assertCount("file_extraction_jobs", 0)
	store.failPut = false

	responses := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() {
			responses <- upload(base, writer, "create", digest(first), first, int64(len(first)))
		}()
	}
	created := <-responses
	replayed := <-responses
	expect(created, 201)
	expect(replayed, 201)
	file := readFile(created)
	if retry := readFile(replayed); retry.ID != file.ID || retry.CurrentVersion.ID != file.CurrentVersion.ID || store.puts != 2 {
		t.Fatal("concurrent retry created another object or stored the bytes again")
	}
	assertCount("objects", 1)
	assertCount("file_extraction_jobs", 1)
	expect(upload(base, writer, "create", digest(second), second, int64(len(second))), 409)

	path := base + "/" + file.ID
	revision := upload(path+"/versions", writer, "update", digest(second), second, int64(len(second)))
	expect(revision, 201)
	latest := readFile(revision)
	if latest.ID != file.ID || latest.Version != file.Version+1 || latest.CurrentVersion.ID == file.CurrentVersion.ID || latest.CurrentVersion.Sequence != 2 {
		t.Fatalf("invalid second file version: %s", revision.Body)
	}
	assertCount("file_versions", 2)
	assertCount("file_extraction_jobs", 2)
	history := get(path+"/versions", reader)
	expect(history, 200)
	var versions struct{ Items []fileVersion }
	if err := json.Unmarshal(history.Body.Bytes(), &versions); err != nil || len(versions.Items) != 2 || versions.Items[0].ID != latest.CurrentVersion.ID {
		t.Fatalf("invalid version history: %s (%v)", history.Body, err)
	}
	oldPath := path + "/versions/" + file.CurrentVersion.ID + "/content"
	for _, tc := range []struct {
		path string
		data []byte
	}{
		{path + "/content", second},
		{oldPath, first},
	} {
		w := get(tc.path, reader)
		expect(w, 200)
		if !bytes.Equal(w.Body.Bytes(), tc.data) || w.Header().Get("X-Zorid-SHA256") != digest(tc.data) || w.Header().Get("X-Klac-SHA256") != digest(tc.data) {
			t.Fatalf("download mismatch for %s", tc.path)
		}
		expect(get(tc.path, outsider), 403)
		expect(get("/v1/workspaces/outside/files"+tc.path[len(base):], outsider), 404)
	}

	// Reject the extraction job after storage succeeds to exercise the transaction boundary.
	if _, err := db.Exec("ALTER TABLE file_extraction_jobs ADD CONSTRAINT reject_new_jobs CHECK (false) NOT VALID"); err != nil {
		t.Fatal(err)
	}
	expect(upload(path+"/versions", writer, "queue-retry", digest(first), first, int64(len(first))), 500)
	assertCount("file_versions", 2)
	assertCount("file_extraction_jobs", 2)
	if current := readFile(get(path, reader)); current.CurrentVersion.ID != latest.CurrentVersion.ID {
		t.Fatal("a failed extraction enqueue published a version")
	}
	if _, err := db.Exec("ALTER TABLE file_extraction_jobs DROP CONSTRAINT reject_new_jobs"); err != nil {
		t.Fatal(err)
	}
	expect(upload(path+"/versions", writer, "queue-retry", digest(first), first, int64(len(first))), 201)
	assertCount("file_versions", 3)
	assertCount("file_extraction_jobs", 3)

}
