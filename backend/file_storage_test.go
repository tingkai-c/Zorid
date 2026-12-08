package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

func TestS3FileStorage(t *testing.T) {
	if os.Getenv("KLAC_TEST_S3") != "1" {
		t.Skip("set KLAC_TEST_S3=1 and point KLAC_S3_* at a private test bucket")
	}
	configured, err := fileStorageFromEnv()
	if err != nil || configured == nil {
		t.Fatalf("configure test storage: %v", err)
	}
	storage := configured.(*s3FileStorage)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	contents := []byte{0, 1, 2, 255}
	workspace := fmt.Sprintf("file-storage-test-%d", time.Now().UnixNano())
	digest := fmt.Sprintf("%x", sha256.Sum256(contents))
	key := fileObjectKey(workspace, digest)
	if key == fileObjectKey(workspace+"-other", digest) {
		t.Fatal("workspaces must have distinct storage keys")
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := storage.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(storage.bucket), Key: aws.String(key)}); err != nil {
			t.Errorf("delete test object: %v", err)
		}
	})

	if err := storage.Put(ctx, key, bytes.NewReader(contents), int64(len(contents))); err != nil {
		t.Fatalf("store object: %v", err)
	}
	different := []byte{4, 3, 2, 1}
	if err := storage.Put(ctx, key, bytes.NewReader(different), int64(len(different))); err != nil {
		t.Fatalf("repeat store: %v", err)
	}
	reader, err := storage.Open(ctx, key)
	if err != nil {
		t.Fatalf("open stored object: %v", err)
	}
	defer reader.Close()
	got, err := io.ReadAll(reader)
	if err != nil || !bytes.Equal(got, contents) {
		t.Fatalf("read immutable object: got %x, error %v", got, err)
	}

	endpoint := strings.TrimRight(os.Getenv("KLAC_S3_ENDPOINT"), "/")
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint+"/"+storage.bucket+"/"+key, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusForbidden {
		t.Fatalf("anonymous S3 download returned %d, want 403", response.StatusCode)
	}
}
