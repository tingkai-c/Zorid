package main

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
)

func TestSearchPassagesCoverLongMixedText(t *testing.T) {
	text := strings.Repeat("長文測試 English technical text ", 45) + "最後一段 final locator"
	passages := searchPassages(text)
	if len(passages) < 2 || !strings.Contains(passages[len(passages)-1].text, "最後一段 final locator") {
		t.Fatal("last passage does not cover the end of the source")
	}
	for _, passage := range passages {
		if len([]rune(passage.text)) > 240 || len(passage.digest) != 64 {
			t.Fatalf("invalid passage: %+v", passage)
		}
	}
}

func TestSearchIndexerLeaseAndKeywordFallback(t *testing.T) {
	db := newTestDatabase(t)
	ctx := context.Background()
	if _, err := db.Exec(`INSERT INTO workspaces VALUES ('test')`); err != nil {
		t.Fatal(err)
	}
	var id string
	if err := db.QueryRow(`INSERT INTO objects(workspace_id,title) VALUES('test','original') RETURNING id`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	indexer := searchIndexer{db: db}
	job, err := indexer.claim(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := indexer.claim(ctx, false); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("active lease was reclaimed: %v", err)
	}
	if _, err := db.Exec(`UPDATE objects SET title='updated 新標題' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if err := indexer.finish(ctx, job, []searchIndexSource{{key: "title", content: "stale"}}, nil, nil); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow(`SELECT count(*) FROM search_sources`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("stale lease published %d rows: %v", count, err)
	}

	indexer.embed = func(context.Context, string, []string) ([][]float32, error) {
		return nil, errors.New("fixture embedding outage")
	}
	if processed, err := indexer.processNext(ctx, false); !processed || err != nil {
		t.Fatalf("keyword indexing: processed=%t err=%v", processed, err)
	}
	var content, state, lastError string
	if err := db.QueryRow(`SELECT content,state,last_error FROM search_sources JOIN search_jobs USING(workspace_id,object_id)`).Scan(&content, &state, &lastError); err != nil {
		t.Fatal(err)
	}
	if content != "updated 新標題" || state != "failed" || !strings.Contains(lastError, "fixture embedding outage") {
		t.Fatalf("expected keyword fallback and failed job, got %q %q %q", content, state, lastError)
	}

	if _, err := db.Exec(`UPDATE search_jobs SET available_at=now()`); err != nil {
		t.Fatal(err)
	}
	backfilled := 0
	indexer.embed = func(_ context.Context, _ string, texts []string) ([][]float32, error) {
		backfilled += len(texts)
		results := make([][]float32, len(texts))
		for i := range results {
			results[i] = make([]float32, embeddingDimensions)
			results[i][0] = 1
		}
		return results, nil
	}
	if processed, err := indexer.processNext(ctx, false); !processed || err != nil {
		t.Fatalf("retry indexing: processed=%t err=%v", processed, err)
	}
	if _, err := db.Exec(`UPDATE search_jobs SET state='pending',available_at=now()`); err != nil {
		t.Fatal(err)
	}
	if processed, err := indexer.processNext(ctx, false); !processed || err != nil {
		t.Fatalf("repeat indexing: processed=%t err=%v", processed, err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM search_passages`).Scan(&count); err != nil || count != 1 || backfilled != 1 {
		t.Fatalf("want one passage and one embedding request, got %d %d %v", count, backfilled, err)
	}
	if err := rebuildSearchIndex(ctx, db, "test"); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT state FROM search_jobs`).Scan(&state); err != nil || state != "pending" {
		t.Fatalf("search rebuild did not queue source: %q %v", state, err)
	}
	if err := db.QueryRow(`SELECT count(*) FROM search_passages`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("search rebuild retained %d passages: %v", count, err)
	}
}

func TestSearchProjectsNestedTextAtItsOwnBlock(t *testing.T) {
	var projected []listedDocumentBlock
	runDocumentTestBun(t, nil, `
		import { bodyNodes, $ensureBlockId } from "@zorid/core/body";
		import { createHeadlessEditor } from "@lexical/headless";
		import { $createListItemNode, $createListNode } from "@lexical/list";
		import { createBinding, syncLexicalUpdateToYjs } from "@lexical/yjs";
		import { $createTextNode, $getRoot } from "lexical";
		import { processDocument } from "./document.ts";
		import * as Y from "yjs";
		const doc = new Y.Doc();
		const editor = createHeadlessEditor({ nodes: bodyNodes });
		const provider = { awareness: { getLocalState: () => null } };
		const binding = createBinding(editor, provider, "object", doc, new Map([["object", doc]]));
		editor.registerUpdateListener(({prevEditorState,editorState,dirtyElements,dirtyLeaves,normalizedNodes,tags}) =>
		  syncLexicalUpdateToYjs(binding, provider, prevEditorState, editorState, dirtyElements, dirtyLeaves, normalizedNodes, tags));
		editor.update(() => {
		  const child = $createListItemNode().append($createTextNode("巢狀 child text"));
		  const parent = $createListItemNode().append($createTextNode("parent text"), $createListNode("bullet").append(child));
		  $ensureBlockId(parent);
		  $ensureBlockId(child);
		  $getRoot().append($createListNode("bullet").append(parent));
		}, {discrete: true, skipTransforms: true});
		const update = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
		console.log(JSON.stringify(processDocument({ operation: "index", updates: [update] }).items));
	`, &projected)
	if len(projected) != 2 || projected[0].Text != "parent text" || projected[1].Text != "巢狀 child text" ||
		projected[0].Depth >= projected[1].Depth || projected[0].ID == projected[1].ID {
		t.Fatalf("unexpected nested search projections: %+v", projected)
	}
}
