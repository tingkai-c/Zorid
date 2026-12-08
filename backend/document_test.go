package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

func TestDocumentCheckpointRestoresPendingUpdates(t *testing.T) {
	db := newTestDatabase(t)
	ctx := context.Background()
	token := func(workspace, actor, kind, role string) string {
		t.Helper()
		c, err := provision(ctx, db, workspace, actor, kind, role)
		if err != nil {
			t.Fatal(err)
		}
		return c.Token
	}
	writer := token("a", "agent", "agent", "writer")
	reader := token("a", "reader", "user", "reader")
	outsider := token("b", "outsider", "user", "writer")
	var id string
	if err := db.QueryRow(`INSERT INTO objects (workspace_id,title,kind) VALUES ('a','Shared','file') RETURNING id`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	path := "/v1/workspaces/a/objects/" + id + "/document"
	var api = newAPI(db)
	call := func(method, suffix, token, key string, body []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path+suffix, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		res := httptest.NewRecorder()
		api.ServeHTTP(res, req)
		return res
	}
	decode := func(res *httptest.ResponseRecorder, status int, dst any) {
		t.Helper()
		if res.Code != status {
			t.Fatalf("wanted %d, got %d: %s", status, res.Code, res.Body)
		}
		if dst != nil {
			if err := json.Unmarshal(res.Body.Bytes(), dst); err != nil {
				t.Fatal(err)
			}
		}
	}

	var updates [][]byte
	runDocumentTestBun(t, nil, `
		import * as Y from "yjs";
		const doc = new Y.Doc();
		const updates = [];
		doc.on("update", update => updates.push(Buffer.from(update).toString("base64")));
		const text = doc.getText("body");
		for (let i = 0; i < 34; i++) text.insert(i, "x");
		console.log(JSON.stringify(updates));
	`, &updates)
	updateBody := func(index int) []byte {
		body, _ := json.Marshal(map[string][]byte{"update": updates[index]})
		return body
	}
	decode(call("GET", "", outsider, "", nil), 403, nil)
	decode(call("GET", "/blocks", outsider, "", nil), 403, nil)
	decode(call("GET", "/blocks/secret", outsider, "", nil), 403, nil)
	var listed documentBlockList
	decode(call("GET", "/blocks", reader, "", nil), 200, &listed)
	if listed.ID != id || listed.Sequence != 0 || listed.Items == nil || len(listed.Items) != 0 {
		t.Fatalf("unexpected empty document block list: %+v", listed)
	}
	decode(call("POST", "/blocks/secret", reader, "blocked", []byte(`{"operation":"append","text":"secret"}`)), 403, nil)
	decode(call("POST", "/updates", reader, "blocked", updateBody(0)), 403, nil)
	decode(call("POST", "/updates", writer, "invalid", []byte(`{"update":"//8="}`)), 400, nil)
	for i := 1; i <= documentCheckpointInterval-1; i++ {
		var result documentResult
		decode(call("POST", "/updates", writer, fmt.Sprintf("add-%d", i), updateBody(i)), 200, &result)
		if result.Sequence != int64(i) {
			t.Fatalf("update %d received sequence %d", i, result.Sequence)
		}
	}
	concurrent := make(chan *httptest.ResponseRecorder, 2)
	for _, i := range []int{32, 33} {
		go func() {
			concurrent <- call("POST", "/updates", writer, fmt.Sprintf("add-%d", i), updateBody(i))
		}()
	}
	for range 2 {
		decode(<-concurrent, 200, nil)
	}

	// Recreate the API after the snapshot, then deliver the dependency it lacks.
	api = newAPI(db)
	var dependency documentResult
	decode(call("POST", "/updates", writer, "dependency", updateBody(0)), 200, &dependency)
	var retry documentResult
	decode(call("POST", "/updates", writer, "dependency", updateBody(0)), 200, &retry)
	decode(call("POST", "/updates", writer, "same-bytes", updateBody(0)), 200, &retry)
	decode(call("POST", "/updates", writer, "dependency", updateBody(1)), 409, nil)
	if dependency.Sequence != 34 || retry.Sequence != 34 {
		t.Fatalf("dependency and retry should share sequence 34: %+v %+v", dependency, retry)
	}
	var state documentState
	decode(call("GET", "", reader, "", nil), 200, &state)
	if state.Checkpoint == nil || state.Checkpoint.Sequence != 32 || state.Through != 34 || len(state.Updates) != 2 {
		t.Fatalf("expected checkpoint and two tail updates: %+v", state)
	}
	var delta documentState
	decode(call("GET", "?after=33", reader, "", nil), 200, &delta)
	if delta.Checkpoint != nil || delta.Through != 34 || len(delta.Updates) != 1 {
		t.Fatalf("expected the final update alone: %+v", delta)
	}
	var rebuilt string
	runDocumentTestBun(t, state.helperUpdates(), `
		import * as Y from "yjs";
		const doc = new Y.Doc();
		for (const update of await Bun.stdin.json()) Y.applyUpdate(doc, Buffer.from(update, "base64"));
		console.log(JSON.stringify(doc.getText("body").toString()));
	`, &rebuilt)
	if rebuilt != strings.Repeat("x", 34) {
		t.Fatalf("checkpoint replay lost or duplicated content: %q", rebuilt)
	}
	var actor string
	if err := db.QueryRow(`SELECT actor_id FROM object_operations
		WHERE workspace_id='a' AND object_id=$1 AND operation_key='dependency'`, id).Scan(&actor); err != nil || actor != "agent" {
		t.Fatalf("missing agent receipt: %q (%v)", actor, err)
	}

	var seed []byte
	runDocumentTestBun(t, nil, `
		import { $createBodyParagraph, $setBlockId, bodyNodes } from "@zorid/core/body";
		import { createHeadlessEditor } from "@lexical/headless";
		import { createBinding, syncLexicalUpdateToYjs } from "@lexical/yjs";
		import { $getRoot, $createTextNode } from "lexical";
		import * as Y from "yjs";
		const doc = new Y.Doc();
		const editor = createHeadlessEditor({ nodes: bodyNodes });
		const provider = { awareness: { getLocalState: () => null } };
		const binding = createBinding(editor, provider, "object", doc, new Map([["object",doc]]));
		editor.registerUpdateListener(({prevEditorState,editorState,dirtyElements,dirtyLeaves,normalizedNodes,tags}) =>
		  syncLexicalUpdateToYjs(binding, provider, prevEditorState, editorState, dirtyElements, dirtyLeaves, normalizedNodes, tags));
		editor.update(() => {
		  const p = $createBodyParagraph();
		  $setBlockId(p, "semantic-test");
		  $getRoot().append(p.append($createTextNode("Initial")));
		}, {discrete:true});
		console.log(JSON.stringify(Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64")));
	`, &seed)
	payload, _ := json.Marshal(map[string][]byte{"update": seed})
	decode(call("POST", "/updates", writer, "seed-block", payload), 200, nil)
	decode(call("POST", "/blocks/semantic-test", writer, "append-block", []byte(`{"operation":"append","text":" changed"}`)), 200, nil)
	decode(call("POST", "/blocks/semantic-test", writer, "stale-edit", []byte(`{"operation":"replace","text":"Replaced","expectedText":"Initial"}`)), 409, nil)
	var last documentResult
	decode(call("POST", "/blocks/semantic-test", writer, "replace-block", []byte(`{"operation":"replace","text":"Replaced","expectedText":"Initial changed"}`)), 200, &last)
	if last.Block == nil || last.Block.Text != "Replaced" || last.Sequence != 37 {
		t.Fatalf("conditional block update returned %+v", last)
	}
	decode(call("POST", "/blocks/semantic-test", writer, "append-block", []byte(`{"operation":"append","text":" changed"}`)), 200, &retry)
	if retry.Sequence != 36 || retry.Block == nil || retry.Block.Text != "Initial changed" {
		t.Fatalf("semantic retry did not return its original result: %+v", retry)
	}
	decode(call("GET", "/blocks", reader, "", nil), 200, &listed)
	if listed.Sequence != last.Sequence || len(listed.Items) != 1 ||
		listed.Items[0].documentBlock != *last.Block || listed.Items[0].Depth != 0 {
		t.Fatalf("reader did not discover the persisted block: %+v", listed)
	}
	var semanticWrites int
	if err := db.QueryRow(`SELECT count(*) FROM document_updates
		WHERE workspace_id='a' AND object_id=$1 AND client_digest IS NULL`, id).Scan(&semanticWrites); err != nil || semanticWrites != 2 {
		t.Fatalf("expected two semantic writes without client digests, got %d (%v)", semanticWrites, err)
	}
}

func TestDocumentSourceWrite(t *testing.T) {
	db := newTestDatabase(t)
	ctx := context.Background()
	agent, err := provision(ctx, db, "a", "agent", "agent", "writer")
	if err != nil {
		t.Fatal(err)
	}
	user, err := provision(ctx, db, "a", "user", "user", "writer")
	if err != nil {
		t.Fatal(err)
	}
	var note, file, pdfVersion, opaqueVersion string
	for kind, id := range map[string]*string{"document": &note, "file": &file} {
		if err := db.QueryRow(`INSERT INTO objects (workspace_id,title,kind) VALUES ('a','Test',$1) RETURNING id`, kind).Scan(id); err != nil {
			t.Fatal(err)
		}
	}
	for i, content := range []struct {
		contentType string
		id          *string
	}{{"application/pdf", &pdfVersion}, {"application/octet-stream", &opaqueVersion}} {
		err := db.QueryRow(`
			INSERT INTO file_versions (workspace_id,object_id,sequence,filename,content_type,size_bytes,sha256,storage_key)
			VALUES ('a',$1,$2,'test',$3,0,repeat('0',64),'test') RETURNING id
		`, file, i+1, content.contentType).Scan(content.id)
		if err != nil {
			t.Fatal(err)
		}
	}
	api := newAPI(db)
	path := "/v1/workspaces/a/objects/" + note + "/document/blocks"
	call := func(method, path, token, key string, edit *documentEdit, want int) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(edit)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		res := httptest.NewRecorder()
		api.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("wanted %d, got %d: %s", want, res.Code, res.Body)
		}
		return res
	}
	page := int64(3)
	ref := sourceReference{WorkspaceID: "a", ObjectID: file, VersionID: &pdfVersion, Page: &page}
	edit := documentEdit{Operation: "appendSource", Source: &ref}
	first := call("POST", path, agent.Token, "cite", &edit, 200)
	retry := call("POST", path, agent.Token, "cite", &edit, 200)
	var result, repeated documentResult
	if json.Unmarshal(first.Body.Bytes(), &result) != nil ||
		json.Unmarshal(retry.Body.Bytes(), &repeated) != nil || !reflect.DeepEqual(result, repeated) ||
		result.Sequence != 1 || result.Block == nil || result.Block.Source == nil ||
		result.Block.Source.VersionID == nil || *result.Block.Source.VersionID != pdfVersion ||
		result.Block.Source.Page == nil || *result.Block.Source.Page != page {
		t.Fatalf("unexpected source edit result: %s", first.Body)
	}
	anchor := path + "/" + result.Block.ID
	call("POST", anchor, user.Token, "cite", &edit, 200)
	ref.VersionID = &opaqueVersion
	call("POST", path, agent.Token, "opaque", &edit, 400)
	ref.WorkspaceID = "b"
	call("POST", path, agent.Token, "cross-workspace", &edit, 403)
	var listed documentBlockList
	res := call("GET", path, user.Token, "", nil, 200)
	if err := json.Unmarshal(res.Body.Bytes(), &listed); err != nil || listed.Sequence != 2 ||
		len(listed.Items) != 2 || listed.Items[0].ID != result.Block.ID ||
		listed.Items[1].Source == nil {
		t.Fatalf("unexpected persisted source blocks: %s", res.Body)
	}
}

func runDocumentTestBun(t *testing.T, input any, script string, result any) {
	t.Helper()
	raw, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("bun", "-e", script)
	cmd.Dir = "../cli"
	cmd.Stdin = bytes.NewReader(raw)
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("Bun test program failed: %v (%s)", err, output)
	}
	if err := json.Unmarshal(output, result); err != nil {
		t.Fatalf("invalid Bun test result: %v (%s)", err, output)
	}
}
