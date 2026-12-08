package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/lib/pq"
)

type searchMatch struct {
	Title      string          `json:"title"`
	Text       string          `json:"text"`
	Source     sourceReference `json:"source"`
	Kind       string          `json:"kind"`
	ObjectKind string          `json:"objectKind"`
}

type searchResult struct {
	Items             []searchMatch `json:"items"`
	SemanticAvailable bool          `json:"semanticAvailable"`
}

type searchLocation struct {
	objectID  string
	sourceKey string
}

type rankedSearchMatch struct {
	searchMatch
	location   searchLocation
	exactTitle bool
	score      float64
}

func registerSearchRoutes(mux *http.ServeMux, db *sql.DB, base string) {
	registerEndpoint(mux, db, "GET "+base+"/search", false, 200, searchWorkspace)
	registerEndpoint(mux, db, "GET "+base+"/search/jobs", false, 200, listSearchJobs)
	registerEndpoint(mux, db, "POST "+base+"/search/jobs/{id}/retry", true, 200, retrySearchJob)
}

func searchWorkspace(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
	params := r.URL.Query()
	query := strings.TrimSpace(params.Get("q"))
	if query == "" || utf8.RuneCountInString(query) > 512 {
		return nil, fail(400, "invalid_search", "Provide a search query of 1–512 characters")
	}
	limit, err := searchLimit(params.Get("limit"))
	if err != nil {
		return nil, err
	}
	kind := params.Get("kind")
	switch kind {
	case "", "document", "file", "collection", "view":
	default:
		return nil, fail(400, "invalid_search", "Choose a supported Object kind")
	}

	ctx, workspace := r.Context(), r.PathValue("workspace")
	terms := searchTerms(query)
	window := max(60, limit*3)
	lexical, err := readSearchMatches(ctx, tx, workspace, lexicalSearchSQL, workspace, kind, query, pq.Array(terms), window)
	if err != nil {
		return nil, err
	}

	var semantic []rankedSearchMatch
	embeddingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	vectors, err := embedText(embeddingCtx, "query", []string{query})
	cancel()
	if err == nil && len(vectors) == 1 && len(vectors[0]) == embeddingDimensions {
		semantic, err = readSearchMatches(ctx, tx, workspace, semanticSearchSQL,
			workspace, kind, embeddingProfile, pq.Array(vectors[0]), window)
		if err != nil {
			return nil, err
		}
	}

	ranked := fuseSearchMatches(lexical, semantic)
	ranked = ranked[:min(len(ranked), limit)]
	items := make([]searchMatch, 0, len(ranked))
	for _, hit := range ranked {
		hit.Text = searchExcerpt(hit.Text, query, terms)
		items = append(items, hit.searchMatch)
	}
	return searchResult{Items: items, SemanticAvailable: len(semantic) > 0}, nil
}

const searchMatchColumns = `
	s.object_id::text, s.source_key, s.block_id::text, s.version_id::text, s.page, o.title`

const lexicalSearchSQL = `
	SELECT ` + searchMatchColumns + `, s.content, o.kind,
		s.source_key = 'title' AND lower(s.content) = lower($3) AS exact_title
	FROM search_sources s
	JOIN objects o ON o.workspace_id = s.workspace_id AND o.id = s.object_id
	CROSS JOIN LATERAL (
		SELECT strpos(lower(s.content), lower($3)) > 0 AS phrase,
			(SELECT count(*) FROM unnest($4::text[]) t(term)
			 WHERE strpos(lower(s.content), lower(t.term)) > 0) AS matched
	) relevance
	WHERE s.workspace_id = $1 AND ($2 = '' OR o.kind = $2)
		AND (relevance.phrase OR relevance.matched > 0)
	ORDER BY exact_title DESC, relevance.matched DESC, relevance.phrase DESC,
		(s.source_key = 'title') DESC, length(s.content), s.object_id, s.source_key
	LIMIT $5`

const semanticSearchSQL = `
	SELECT ` + searchMatchColumns + `, best.content, o.kind, false
	FROM search_sources s
	JOIN objects o ON o.workspace_id = s.workspace_id AND o.id = s.object_id
	CROSS JOIN LATERAL (
		SELECT candidate.content, similarity.cosine
		FROM (
			SELECT p.content, p.embedding, p.ordinal
			FROM search_passages p WHERE p.workspace_id = s.workspace_id AND p.object_id = s.object_id
				AND p.source_key = s.source_key AND p.embedding_profile = $3
			UNION ALL
			SELECT s.content, s.embedding, 2147483647 WHERE s.embedding_profile = $3
		) candidate
		CROSS JOIN LATERAL (
			SELECT sum(pair.a::double precision * pair.b)
				/ nullif(sqrt(sum(pair.a::double precision ^ 2) * sum(pair.b::double precision ^ 2)), 0) AS cosine
			FROM unnest(candidate.embedding, $4::real[]) pair(a, b)
		) similarity
		WHERE cardinality(candidate.embedding) = cardinality($4::real[]) AND similarity.cosine > 0
		ORDER BY similarity.cosine DESC, candidate.ordinal
		LIMIT 1
	) best
	WHERE s.workspace_id = $1 AND ($2 = '' OR o.kind = $2)
	ORDER BY best.cosine DESC, s.object_id, s.source_key
	LIMIT $5`

func readSearchMatches(ctx context.Context, tx *sql.Tx, workspace, query string, args ...any) ([]rankedSearchMatch, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var matches []rankedSearchMatch
	for rows.Next() {
		var hit rankedSearchMatch
		if err := rows.Scan(&hit.location.objectID, &hit.location.sourceKey, &hit.Source.BlockID,
			&hit.Source.VersionID, &hit.Source.Page, &hit.Title, &hit.Text, &hit.ObjectKind, &hit.exactTitle); err != nil {
			return nil, err
		}
		hit.Source.WorkspaceID = workspace
		hit.Source.ObjectID = hit.location.objectID
		switch {
		case hit.Source.BlockID != nil:
			hit.Kind = "block"
		case hit.Source.VersionID != nil:
			hit.Kind = "page"
		default:
			hit.Kind = "title"
		}
		matches = append(matches, hit)
	}
	return matches, rows.Err()
}

func fuseSearchMatches(lexical, semantic []rankedSearchMatch) []rankedSearchMatch {
	const rankConstant = 60
	byLocation := make(map[searchLocation]rankedSearchMatch, len(lexical)+len(semantic))
	for _, group := range [][]rankedSearchMatch{lexical, semantic} {
		for rank, hit := range group {
			prior := byLocation[hit.location]
			hit.score = prior.score + 1/float64(rankConstant+rank+1)
			hit.exactTitle = hit.exactTitle || prior.exactTitle
			if prior.score > 0 {
				hit.Text = prior.Text
			}
			byLocation[hit.location] = hit
		}
	}
	matches := make([]rankedSearchMatch, 0, len(byLocation))
	for _, hit := range byLocation {
		matches = append(matches, hit)
	}
	sort.Slice(matches, func(i, j int) bool {
		a, b := matches[i], matches[j]
		if a.exactTitle != b.exactTitle {
			return a.exactTitle
		}
		if a.score != b.score {
			return a.score > b.score
		}
		if a.location.objectID != b.location.objectID {
			return a.location.objectID < b.location.objectID
		}
		return a.location.sourceKey < b.location.sourceKey
	})
	return matches
}

func searchTerms(query string) []string {
	var terms []string
	seen := make(map[string]bool)
	start := -1
	han := false
	add := func(end int) {
		if start < 0 {
			return
		}
		term := strings.ToLower(query[start:end])
		if !seen[term] {
			terms = append(terms, term)
			seen[term] = true
		}
		start = -1
	}
	for index, letter := range query {
		if !unicode.IsLetter(letter) && !unicode.IsNumber(letter) && !unicode.IsMark(letter) {
			add(index)
			continue
		}
		isHan := unicode.Is(unicode.Han, letter)
		if start >= 0 && han != isHan {
			add(index)
		}
		if start < 0 {
			start, han = index, isHan
		}
	}
	add(len(query))
	return terms
}

func searchExcerpt(content, query string, terms []string) string {
	const excerptLength = 280
	text := []rune(strings.Join(strings.Fields(content), " "))
	if len(text) <= excerptLength {
		return string(text)
	}
	folded := strings.ToLower(string(text))
	match := strings.Index(folded, strings.ToLower(query))
	for _, term := range terms {
		if match != -1 {
			break
		}
		match = strings.Index(folded, term)
	}
	start := 0
	if match >= 0 {
		start = max(0, utf8.RuneCountInString(folded[:match])-70)
	}
	start = min(start, len(text)-excerptLength)
	end := start + excerptLength
	snippet := string(text[start:end])
	if start > 0 {
		snippet = "…" + snippet
	}
	if end < len(text) {
		snippet += "…"
	}
	return snippet
}

func searchLimit(raw string) (int, error) {
	if raw == "" {
		return 20, nil
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit < 1 || limit > 100 {
		return 0, fail(400, "invalid_search", "Limit must be 1–100")
	}
	return limit, nil
}
