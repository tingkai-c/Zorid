package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

const (
	legacyFileNameHeader   = "X-Klac-Filename"
	legacyFileDigestHeader = "X-Klac-SHA256"
	fileNameHeader         = "X-Zorid-Filename"
	fileDigestHeader       = "X-Zorid-SHA256"
)

type fileUpload struct {
	file        *os.File
	size        int64
	filename    string
	contentType string
	digest      string
}

func prepareFileUpload(path, contentType string) (upload fileUpload, err error) {
	// Reject non-regular files before opening, including named pipes.
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return upload, errors.New("provide a readable regular file")
	}
	file, err := os.Open(path)
	if err != nil {
		return upload, errors.New("could not open the input file")
	}
	defer func() {
		if err != nil {
			file.Close()
		}
	}()
	if contentType == "" {
		var prefix [512]byte
		n, readErr := file.ReadAt(prefix[:], 0)
		if readErr != nil && readErr != io.EOF {
			return upload, errors.New("could not read the input file")
		}
		contentType = "application/octet-stream"
		if n > 0 {
			contentType = http.DetectContentType(prefix[:n])
		}
	}
	hash := sha256.New()
	n, err := io.Copy(hash, io.NewSectionReader(file, 0, info.Size()))
	if err != nil || n != info.Size() {
		return upload, errors.New("could not read the input file")
	}
	return fileUpload{file, n, filepath.Base(path), contentType, hex.EncodeToString(hash.Sum(nil))}, nil
}

func (upload fileUpload) body() io.Reader {
	if upload.size == 0 {
		return http.NoBody
	}
	return io.NewSectionReader(upload.file, 0, upload.size)
}

func (upload fileUpload) setHeaders(req *http.Request) {
	req.ContentLength = upload.size
	req.Header.Set("Content-Type", upload.contentType)
	filename := url.PathEscape(upload.filename)
	req.Header.Set(fileNameHeader, filename)
	req.Header.Set(legacyFileNameHeader, filename)
	req.Header.Set(fileDigestHeader, upload.digest)
	req.Header.Set(legacyFileDigestHeader, upload.digest)
}

func saveFileDownload(resp *http.Response, path string, out, errOut io.Writer) int {
	expected := resp.Header.Get(fileDigestHeader)
	if expected == "" {
		expected = resp.Header.Get(legacyFileDigestHeader)
	}
	if digest, err := hex.DecodeString(expected); err != nil || len(digest) != sha256.Size {
		return fail(errOut, 1, "invalid_response", "API response is missing a valid file digest")
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".zorid-download-*")
	if err != nil {
		return fail(errOut, 1, "output_error", "could not create a temporary download file")
	}
	defer os.Remove(file.Name())

	hash := sha256.New()
	n, copyErr := io.Copy(io.MultiWriter(file, hash), resp.Body)
	closeErr := file.Close()
	if copyErr != nil || closeErr != nil {
		return fail(errOut, 1, "download_error", "could not save the complete download")
	}
	actual := hex.EncodeToString(hash.Sum(nil))
	if !strings.EqualFold(expected, actual) {
		return fail(errOut, 1, "digest_mismatch", "downloaded bytes do not match the file digest")
	}
	if err := os.Rename(file.Name(), path); err != nil {
		return fail(errOut, 1, "output_error", "could not move the download to the output path")
	}
	result := struct {
		Path   string `json:"path"`
		Size   int64  `json:"size"`
		SHA256 string `json:"sha256"`
	}{path, n, actual}
	if err := json.NewEncoder(out).Encode(result); err != nil {
		return fail(errOut, 1, "output_error", "could not write the response")
	}
	return 0
}
