package main

import (
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFileUpload(t *testing.T) {
	path := filepath.Join(t.TempDir(), "簡 報.pdf")
	const original = "%PDF-1.7\n"
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}

	exit, out, stderr := invoke(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/workspaces/w1/files/file-id/versions" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get(fileNameHeader) != "%E7%B0%A1%20%E5%A0%B1.pdf" ||
			r.Header.Get(fileDigestHeader) != fmt.Sprintf("%x", sha256.Sum256([]byte(original))) ||
			r.Header.Get(legacyFileNameHeader) != r.Header.Get(fileNameHeader) ||
			r.Header.Get(legacyFileDigestHeader) != r.Header.Get(fileDigestHeader) ||
			r.Header.Get("Idempotency-Key") != "revision" ||
			r.Header.Get("Content-Type") != "application/pdf" ||
			r.ContentLength != int64(len(original)) {
			t.Error("upload metadata did not match the local file")
		}
		body, err := io.ReadAll(r.Body)
		if err != nil || string(body) != original {
			t.Errorf("upload body %q, err %v", body, err)
		}
		io.WriteString(w, `{"id":"file-id"}`)
	}, "file", "upload", "--id", "file-id", "--file", path, "--key", "revision")
	if exit != 0 || out != "{\"id\":\"file-id\"}\n" || stderr != "" {
		t.Fatalf("exit=%d stdout=%s stderr=%s", exit, out, stderr)
	}
}

func TestFileDownloadPublishesAfterDigestCheck(t *testing.T) {
	path := filepath.Join(t.TempDir(), "output")
	const original = "existing bytes"
	const download = "downloaded bytes\x00"
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	args := []string{"file", "download", "--id", "file-id", "--version", "version-id", "--out", path}
	fetch := func(expected string) (int, string, string) {
		return invoke(t, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet || r.URL.Path != "/v1/workspaces/w1/files/file-id/versions/version-id/content" {
				t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			}
			w.Header().Set(legacyFileDigestHeader, fmt.Sprintf("%x", sha256.Sum256([]byte(expected))))
			io.WriteString(w, download)
		}, args...)
	}

	exit, out, stderr := fetch(original)
	if exit != 1 || out != "" || !strings.Contains(stderr, "digest_mismatch") {
		t.Fatalf("exit=%d stdout=%s stderr=%s", exit, out, stderr)
	}
	if saved, err := os.ReadFile(path); err != nil || string(saved) != original {
		t.Fatalf("failed download changed output to %q, err %v", saved, err)
	}
	if files, err := os.ReadDir(filepath.Dir(path)); err != nil || len(files) != 1 {
		t.Fatalf("failed download left a temporary file: %v, err %v", files, err)
	}

	exit, out, stderr = fetch(download)
	if exit != 0 || !strings.Contains(out, fmt.Sprintf("%x", sha256.Sum256([]byte(download)))) || stderr != "" {
		t.Fatalf("exit=%d stdout=%s stderr=%s", exit, out, stderr)
	}
	if saved, err := os.ReadFile(path); err != nil || string(saved) != download {
		t.Fatalf("successful download saved %q, err %v", saved, err)
	}
}
