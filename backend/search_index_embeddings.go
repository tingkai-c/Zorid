package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strings"
	"unicode"

	"github.com/lib/pq"
)

type searchPassage struct {
	text   string
	digest string
	vector []float32
}

func searchPassages(text string) []searchPassage {
	const window = 240
	const overlap = 32
	runes := []rune(strings.Join(strings.Fields(text), " "))
	var passages []searchPassage
	for start := 0; start < len(runes); {
		end := min(start+window, len(runes))
		if end < len(runes) {
			for at := end; at > end-overlap; at-- {
				if unicode.IsSpace(runes[at]) {
					end = at
					break
				}
			}
		}
		passage := strings.TrimSpace(string(runes[start:end]))
		passages = append(passages, searchPassage{text: passage, digest: fmt.Sprintf("%x", sha256.Sum256([]byte(passage)))})
		if end == len(runes) {
			break
		}
		start = end - overlap
		for start < end && unicode.IsSpace(runes[start]) {
			start++
		}
	}
	return passages
}

func (indexer searchIndexer) populateEmbeddings(ctx context.Context, workspace string, sources []searchIndexSource) error {
	if indexer.embed == nil {
		return nil
	}
	var passages []*searchPassage
	for i := range sources {
		sources[i].passages = searchPassages(sources[i].content)
		for j := range sources[i].passages {
			passages = append(passages, &sources[i].passages[j])
		}
	}
	const batchSize = 16
	for start := 0; start < len(passages); start += batchSize {
		batch := passages[start:min(start+batchSize, len(passages))]
		if err := indexer.embedBatch(ctx, workspace, batch); err != nil {
			return fmt.Errorf("semantic indexing unavailable: %w", err)
		}
	}
	return nil
}

func (indexer searchIndexer) embedBatch(ctx context.Context, workspace string, batch []*searchPassage) error {
	digests := make([]string, len(batch))
	for i, passage := range batch {
		digests[i] = passage.digest
	}
	rows, err := indexer.db.QueryContext(ctx, `SELECT content_digest,embedding FROM search_embedding_cache
		WHERE workspace_id=$1 AND embedding_profile=$2 AND content_digest=ANY($3)`, workspace, embeddingProfile, pq.Array(digests))
	if err != nil {
		return err
	}
	defer rows.Close()
	known := make(map[string][]float32, len(batch))
	for rows.Next() {
		var digest string
		var vector []float32
		if err := rows.Scan(&digest, pq.Array(&vector)); err != nil {
			return err
		}
		if len(vector) == embeddingDimensions {
			known[digest] = vector
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()

	var missing []*searchPassage
	var texts []string
	for _, passage := range batch {
		if vector := known[passage.digest]; vector != nil {
			passage.vector = vector
		} else {
			missing = append(missing, passage)
			texts = append(texts, passage.text)
		}
	}
	if len(missing) == 0 {
		return nil
	}

	vectors, err := indexer.embed(ctx, "passage", texts)
	if err != nil {
		return err
	}
	if len(vectors) != len(missing) {
		return fmt.Errorf("embedding service returned %d vectors for %d passages", len(vectors), len(missing))
	}
	for i, vector := range vectors {
		if len(vector) != embeddingDimensions {
			return fmt.Errorf("embedding service returned %d dimensions, expected %d", len(vector), embeddingDimensions)
		}
		passage := missing[i]
		passage.vector = vector
		if _, err = indexer.db.ExecContext(ctx, `INSERT INTO search_embedding_cache
			(workspace_id,embedding_profile,content_digest,embedding) VALUES($1,$2,$3,$4)
			ON CONFLICT (workspace_id,embedding_profile,content_digest) DO UPDATE SET embedding=EXCLUDED.embedding`,
			workspace, embeddingProfile, passage.digest, pq.Array(vector)); err != nil {
			return err
		}
	}
	return nil
}
