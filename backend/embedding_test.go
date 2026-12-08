package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

func TestEmbeddingRejectsDifferentModelProfile(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		vector := make([]float32, embeddingDimensions)
		vector[0] = 1
		_ = json.NewEncoder(w).Encode(map[string]any{
			"profile": "different-model",
			"vectors": [][]float32{vector},
		})
	}))
	defer server.Close()
	t.Setenv("KLAC_EMBEDDING_URL", server.URL)
	if _, err := embedText(context.Background(), "query", []string{"campus heating"}); err == nil {
		t.Fatal("accepted a vector from a different embedding profile")
	}
}

func TestEmbeddingMultilingualModel(t *testing.T) {
	if os.Getenv("KLAC_TEST_EMBEDDING") == "" {
		t.Skip("set KLAC_TEST_EMBEDDING=1 with the embedding service running")
	}
	ctx := context.Background()
	passages, err := embedText(ctx, "passage", []string{
		"A geothermal heat pump uses the stable underground temperature to warm the school building in winter.",
		"The biology class observed a colony of ants crawling on the forest floor.",
		"A school library in Taipei extended its hours during winter exams.",
	})
	if err != nil {
		t.Fatal(err)
	}
	queries, err := embedText(ctx, "query", []string{
		"校舍如何利用地底的恆溫過冬？",
		"How can a classroom stay cozy with energy harvested beneath the surface?",
	})
	if err != nil {
		t.Fatal(err)
	}
	for i, query := range queries {
		scores := make([]float64, len(passages))
		for j, passage := range passages {
			for k, value := range passage {
				scores[j] += float64(value) * float64(query[k])
			}
		}
		if scores[0] <= max(scores[1], scores[2]) {
			t.Errorf("query %d did not rank the geothermal passage first: %v", i, scores)
		}
	}
}
