package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"strings"
	"time"
)

const (
	embeddingProfile    = "Xenova/multilingual-e5-small@761b726dd34fb83930e26aab4e9ac3899aa1fa78/model_quantized/mean-l2-v1"
	embeddingDimensions = 384
	embeddingBatchSize  = 8
)

var embeddingHTTPClient = &http.Client{
	Timeout: 10 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

func embedText(ctx context.Context, kind string, texts []string) ([][]float32, error) {
	if kind != "query" && kind != "passage" {
		return nil, errors.New("invalid embedding kind")
	}
	baseURL := os.Getenv("KLAC_EMBEDDING_URL")
	if baseURL == "" {
		baseURL = "http://127.0.0.1:8274"
	}
	endpoint := strings.TrimRight(baseURL, "/") + "/embed"
	vectors := make([][]float32, 0, len(texts))
	for start := 0; start < len(texts); start += embeddingBatchSize {
		batch := texts[start:min(start+embeddingBatchSize, len(texts))]
		result, err := fetchEmbeddings(ctx, endpoint, kind, batch)
		if err != nil {
			return nil, err
		}
		vectors = append(vectors, result...)
	}
	return vectors, nil
}

func fetchEmbeddings(ctx context.Context, endpoint, kind string, texts []string) ([][]float32, error) {
	payload, err := json.Marshal(struct {
		Kind  string   `json:"kind"`
		Texts []string `json:"texts"`
	}{kind, texts})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := embeddingHTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("embedding service: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("embedding service returned HTTP %d", resp.StatusCode)
	}
	var result struct {
		Profile string      `json:"profile"`
		Vectors [][]float32 `json:"vectors"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 128<<10)).Decode(&result); err != nil {
		return nil, fmt.Errorf("decode embedding response: %w", err)
	}
	if result.Profile != embeddingProfile || len(result.Vectors) != len(texts) {
		return nil, errors.New("embedding response profile or vector count mismatch")
	}
	for _, vector := range result.Vectors {
		if len(vector) != embeddingDimensions {
			return nil, errors.New("embedding vector dimension mismatch")
		}
		var normSquared float64
		for _, value := range vector {
			normSquared += float64(value) * float64(value)
		}
		if math.IsNaN(normSquared) || math.Abs(normSquared-1) > 0.001 {
			return nil, errors.New("embedding vector is not normalized")
		}
	}
	return result.Vectors, nil
}
