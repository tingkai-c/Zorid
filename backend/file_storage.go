package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go/transport/http"
)

type s3FileStorage struct {
	client *s3.Client
	bucket string
}

func fileObjectKey(workspaceID, digest string) string {
	return fmt.Sprintf("workspaces/%x/sha256/%s", sha256.Sum256([]byte(workspaceID)), digest)
}

func fileStorageFromEnv() (fileStorage, error) {
	endpoint := os.Getenv("KLAC_S3_ENDPOINT")
	bucket := os.Getenv("KLAC_S3_BUCKET")
	accessKey := os.Getenv("KLAC_S3_ACCESS_KEY_ID")
	secretKey := os.Getenv("KLAC_S3_SECRET_ACCESS_KEY")
	region := os.Getenv("KLAC_S3_REGION")
	if endpoint == "" && bucket == "" && accessKey == "" && secretKey == "" && region == "" {
		return nil, nil
	}
	if endpoint == "" || bucket == "" || accessKey == "" || secretKey == "" {
		return nil, errors.New("KLAC_S3_ENDPOINT, KLAC_S3_BUCKET, KLAC_S3_ACCESS_KEY_ID and KLAC_S3_SECRET_ACCESS_KEY must all be set")
	}
	parsedEndpoint, err := url.Parse(endpoint)
	if err != nil || parsedEndpoint.Hostname() == "" || parsedEndpoint.User != nil ||
		(parsedEndpoint.Scheme != "http" && parsedEndpoint.Scheme != "https") ||
		(parsedEndpoint.Path != "" && parsedEndpoint.Path != "/") ||
		parsedEndpoint.RawQuery != "" || parsedEndpoint.Fragment != "" {
		return nil, errors.New("KLAC_S3_ENDPOINT must be an HTTP or HTTPS origin")
	}
	if region == "" {
		region = "us-east-1"
	}
	client := s3.New(s3.Options{
		BaseEndpoint:               aws.String(endpoint),
		Region:                     region,
		Credentials:                credentials.NewStaticCredentialsProvider(accessKey, secretKey, ""),
		UsePathStyle:               true,
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
	})
	return &s3FileStorage{client: client, bucket: bucket}, nil
}

func (storage *s3FileStorage) Put(ctx context.Context, key string, body io.ReadSeeker, size int64) error {
	_, err := storage.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:        aws.String(storage.bucket),
		Key:           aws.String(key),
		Body:          body,
		ContentLength: aws.Int64(size),
		IfNoneMatch:   aws.String("*"),
	})
	var response *http.ResponseError
	if errors.As(err, &response) && response.HTTPStatusCode() == 412 {
		// The workspace and SHA-256 already identify the immutable bytes.
		return nil
	}
	return err
}

func (storage *s3FileStorage) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	result, err := storage.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(storage.bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return nil, err
	}
	return result.Body, nil
}
