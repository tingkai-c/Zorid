package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/lib/pq"
)

type queryFilter struct {
	PropertyID string          `json:"propertyId"`
	Op         string          `json:"op"`
	Value      json.RawMessage `json:"value"`
}
type querySort struct {
	PropertyID string `json:"propertyId"`
	Direction  string `json:"direction"`
}
type objectQuery struct {
	TitleContains string        `json:"titleContains,omitempty"`
	CollectionID  string        `json:"collectionId,omitempty"`
	Kind          string        `json:"kind,omitempty"`
	Filters       []queryFilter `json:"filters,omitempty"`
	Sort          []querySort   `json:"sort,omitempty"`
}
type pageOptions struct {
	TitleFilter string `json:"titleFilter,omitempty"`
	Limit       *int   `json:"limit,omitempty"`
	Offset      int    `json:"offset,omitempty"`
}
type queryRequest struct {
	Query *objectQuery `json:"query"`
	pageOptions
}
type objectPage struct {
	Items      []detailedObject `json:"items"`
	NextOffset *int             `json:"nextOffset"`
}
type viewInput struct {
	Title   string          `json:"title"`
	Query   *objectQuery    `json:"query"`
	Layout  string          `json:"layout,omitempty"`
	Columns []string        `json:"columns,omitempty"`
	GroupBy json.RawMessage `json:"groupBy,omitempty"`
	Version *int64          `json:"version,omitempty"`
}
type savedView struct {
	detailedObject
	Query   objectQuery `json:"query"`
	Layout  string      `json:"layout"`
	Columns []string    `json:"columns"`
	GroupBy *string     `json:"groupBy,omitempty"`
}
type queryPlan struct {
	args  []any
	where []string
	order []string
}

func (p *queryPlan) bind(value any) string {
	p.args = append(p.args, value)
	return fmt.Sprintf("$%d", len(p.args))
}
func invalidQuery(message string) error { return fail(400, "invalid_query", message) }

func queryDefinitions(ctx context.Context, tx *sql.Tx, workspace string, ids []string) (map[string]propertyDef, error) {
	fields := make(map[string]propertyDef, len(ids))
	for _, id := range ids {
		if !uuidPattern.MatchString(id) {
			return nil, invalidQuery("Invalid property ID")
		}
	}
	if len(ids) == 0 {
		return fields, nil
	}
	rows, err := tx.QueryContext(ctx, "SELECT id,value_type,multiple FROM property_definitions WHERE workspace_id=$1 AND id=ANY($2::uuid[])", workspace, pq.Array(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var f propertyDef
		if err := rows.Scan(&id, &f.ValueType, &f.Multiple); err != nil {
			return nil, err
		}
		fields[id] = f
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, ok := fields[strings.ToLower(id)]; !ok {
			return nil, invalidQuery("Unknown property " + id)
		}
	}
	return fields, nil
}

func compileQuery(ctx context.Context, tx *sql.Tx, workspace string, q *objectQuery, columns []string) (queryPlan, error) {
	p := queryPlan{args: []any{workspace}, where: []string{"o.workspace_id=$1"}}
	if q == nil || len(q.Filters) > 32 || len(q.Sort) > 8 || len(columns) > 128 {
		return p, invalidQuery("Provide a query with at most 32 filters, 8 sorts and 128 columns")
	}
	if q.TitleContains != "" {
		p.where = append(p.where, "strpos(lower(o.title), lower("+p.bind(q.TitleContains)+"::text)) > 0")
	}
	if q.Kind != "" {
		switch q.Kind {
		case "document", "collection", "view", "file":
		default:
			return p, invalidQuery("Invalid object kind")
		}
		p.where = append(p.where, "o.kind="+p.bind(q.Kind))
	}
	if q.CollectionID != "" {
		if !uuidPattern.MatchString(q.CollectionID) {
			return p, invalidQuery("Invalid collection ID")
		}
		var exists bool
		err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT FROM objects WHERE workspace_id=$1 AND id=$2 AND kind='collection')", workspace, q.CollectionID).Scan(&exists)
		if err != nil {
			return p, err
		}
		if !exists {
			return p, invalidQuery("Unknown collection")
		}
		p.where = append(p.where, "EXISTS (SELECT FROM collection_members cm WHERE cm.workspace_id=o.workspace_id AND cm.object_id=o.id AND cm.collection_id="+p.bind(q.CollectionID)+"::uuid)")
	}
	ids := append([]string(nil), columns...)
	for _, f := range q.Filters {
		ids = append(ids, f.PropertyID)
	}
	for _, s := range q.Sort {
		ids = append(ids, s.PropertyID)
	}
	defs, err := queryDefinitions(ctx, tx, workspace, ids)
	if err != nil {
		return p, err
	}
	for _, f := range q.Filters {
		field := defs[strings.ToLower(f.PropertyID)]
		pred, err := p.filter(field, f)
		if err != nil {
			return p, err
		}
		p.where = append(p.where, pred)
	}
	for _, s := range q.Sort {
		id := strings.ToLower(s.PropertyID)
		field := defs[id]
		if field.Multiple || field.ValueType == "reference" || (s.Direction != "asc" && s.Direction != "desc") {
			return p, invalidQuery("Invalid sort for " + id)
		}
		expr := "(o.properties ->> " + p.bind(id) + "::text)"
		switch field.ValueType {
		case "number":
			expr += "::numeric"
		case "boolean":
			expr += "::boolean"
		}
		p.order = append(p.order, expr+" "+s.Direction+" NULLS LAST")
	}
	p.order = append(p.order, "o.id ASC")
	return p, nil
}

// Validate literals before building SQL. Property identifiers and values are always bound parameters.
func (p *queryPlan) filter(field propertyDef, f queryFilter) (string, error) {
	id := strings.ToLower(f.PropertyID)
	bad := func() (string, error) { return "", invalidQuery("Invalid " + f.Op + " filter for " + id) }
	switch f.Op {
	case "eq":
		if field.Multiple {
			return bad()
		}
	case "contains":
		if !field.Multiple && field.ValueType != "text" {
			return bad()
		}
	case "gte", "lte":
		if field.Multiple || (field.ValueType != "date" && field.ValueType != "number") {
			return bad()
		}
	default:
		return bad()
	}
	// Every predicate consumes one scalar, even membership in a multi-value field.
	if _, err := checkValues(propertyDef{ID: id, ValueType: field.ValueType}, f.Value); err != nil {
		return bad()
	}
	var text string
	if field.ValueType == "text" || field.ValueType == "reference" {
		if err := json.Unmarshal(f.Value, &text); err != nil {
			return bad()
		}
	}
	key := p.bind(id)
	if field.ValueType == "reference" {
		return "EXISTS (SELECT FROM object_references r WHERE r.workspace_id=o.workspace_id AND r.object_id=o.id AND r.property_id=" + key + "::uuid AND r.target_id=" + p.bind(text) + "::uuid)", nil
	}
	elem := "(o.properties -> " + key + "::text)"
	switch f.Op {
	case "eq":
		return elem + " = " + p.bind(string(f.Value)) + "::jsonb", nil
	case "contains":
		if field.Multiple {
			return elem + " @> jsonb_build_array(" + p.bind(string(f.Value)) + "::jsonb)", nil
		}
		return "strpos(o.properties ->> " + key + "::text, " + p.bind(text) + "::text) > 0", nil
	default:
		op := " >= "
		if f.Op == "lte" {
			op = " <= "
		}
		return elem + op + p.bind(string(f.Value)) + "::jsonb", nil
	}
}

func runObjectQuery(ctx context.Context, tx *sql.Tx, workspace string, q *objectQuery, page pageOptions) (objectPage, error) {
	out := objectPage{Items: []detailedObject{}}
	n := 50
	if page.Limit != nil {
		n = *page.Limit
	}
	if n < 1 || n > 100 || page.Offset < 0 || page.Offset > 2147483647 {
		return out, invalidQuery("Limit must be 1–100 and offset must be a nonnegative 32-bit integer")
	}
	p, err := compileQuery(ctx, tx, workspace, q, nil)
	if err != nil {
		return out, err
	}
	if page.TitleFilter != "" {
		p.where = append(p.where, "strpos(lower(o.title), lower("+p.bind(page.TitleFilter)+"::text)) > 0")
	}
	// Select and order only IDs before expanding reference values for this page.
	pageIDs := "SELECT o.id FROM objects o WHERE " + strings.Join(p.where, " AND ") + " ORDER BY " + strings.Join(p.order, ",") + " LIMIT " + p.bind(n+1) + " OFFSET " + p.bind(page.Offset)
	statement := "SELECT " + detailFields + " FROM unnest(ARRAY(" + pageIDs + ")) WITH ORDINALITY AS page(id,position) JOIN object_details o ON o.workspace_id=$1 AND o.id=page.id ORDER BY page.position"
	rows, err := tx.QueryContext(ctx, statement, p.args...)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		item, err := scanDetailed(rows)
		if err != nil {
			return out, err
		}
		out.Items = append(out.Items, item)
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	if len(out.Items) > n {
		next := page.Offset + n
		out.NextOffset = &next
		out.Items = out.Items[:n]
	}
	return out, nil
}
func readView(ctx context.Context, tx *sql.Tx, w, id string) (savedView, error) {
	var view savedView
	if !uuidPattern.MatchString(id) {
		return view, fail(404, "not_found", "View not found")
	}
	var query []byte
	err := tx.QueryRowContext(ctx, "SELECT query,layout,columns,group_by FROM saved_views WHERE workspace_id=$1 AND object_id=$2", w, id).Scan(&query, &view.Layout, pq.Array(&view.Columns), &view.GroupBy)
	if errors.Is(err, sql.ErrNoRows) {
		return view, fail(404, "not_found", "View not found")
	}
	if err != nil {
		return view, err
	}
	if err := json.Unmarshal(query, &view.Query); err != nil {
		return view, err
	}
	view.detailedObject, err = readDetailed(ctx, tx, w, id)
	return view, err
}
func saveView(r *http.Request, tx *sql.Tx, _ string, raw json.RawMessage) (any, error) {
	var in viewInput
	if err := decodeInput(raw, &in); err != nil {
		return nil, err
	}
	return writeView(r.Context(), tx, r.PathValue("workspace"), r.PathValue("id"), in)
}

func createDatabase(r *http.Request, tx *sql.Tx, _ string, raw json.RawMessage) (any, error) {
	var in struct {
		Title string `json:"title"`
	}
	if err := decodeInput(raw, &in); err != nil {
		return nil, err
	}
	if !validTitle(in.Title) {
		return nil, fail(400, "invalid_title", "Provide a nonempty title")
	}
	ctx, workspace := r.Context(), r.PathValue("workspace")
	var collectionID string
	if err := tx.QueryRowContext(ctx, "INSERT INTO objects(workspace_id,title,kind) VALUES ($1,$2,'collection') RETURNING id", workspace, in.Title).Scan(&collectionID); err != nil {
		return nil, err
	}
	return writeView(ctx, tx, workspace, "", viewInput{
		Title:  in.Title,
		Query:  &objectQuery{CollectionID: collectionID},
		Layout: "table",
	})
}

func writeView(ctx context.Context, tx *sql.Tx, w, id string, in viewInput) (savedView, error) {
	var empty savedView
	if !validTitle(in.Title) {
		return empty, fail(400, "invalid_title", "Provide a nonempty title")
	}
	if in.Layout == "" {
		in.Layout = "list"
	}
	if in.Layout != "list" && in.Layout != "table" {
		return empty, invalidQuery("Layout must be list or table")
	}
	if in.Columns == nil {
		in.Columns = []string{}
	}
	seen := map[string]bool{}
	for _, v := range in.Columns {
		id := strings.ToLower(v)
		if seen[id] {
			return empty, invalidQuery("Duplicate column " + id)
		}
		seen[id] = true
	}
	if _, err := compileQuery(ctx, tx, w, in.Query, in.Columns); err != nil {
		return empty, err
	}
	var groupBy *string
	if in.GroupBy != nil {
		if err := json.Unmarshal(in.GroupBy, &groupBy); err != nil {
			return empty, invalidQuery("Group by must be a property ID or null")
		}
		if groupBy != nil {
			if _, err := queryDefinitions(ctx, tx, w, []string{*groupBy}); err != nil {
				return empty, err
			}
		}
	}
	if id == "" {
		if in.Version != nil {
			return empty, fail(400, "invalid_version", "Version is assigned on create")
		}
		if err := tx.QueryRowContext(ctx, "INSERT INTO objects(workspace_id,title,kind) VALUES ($1,$2,'view') RETURNING id", w, in.Title).Scan(&id); err != nil {
			return empty, err
		}
	} else {
		if in.Version == nil || *in.Version < 1 {
			return empty, fail(400, "invalid_version", "Provide a positive version")
		}
		if !uuidPattern.MatchString(id) {
			return empty, fail(404, "not_found", "View not found")
		}
		res, err := tx.ExecContext(ctx, "UPDATE objects SET title=$3,version=version+1 WHERE workspace_id=$1 AND id=$2 AND kind='view' AND version=$4", w, id, in.Title, *in.Version)
		if err != nil {
			return empty, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return empty, err
		}
		if n == 0 {
			if _, err := readView(ctx, tx, w, id); err != nil {
				return empty, err
			}
			return empty, fail(409, "version_conflict", "View has changed")
		}
	}
	query, err := json.Marshal(in.Query)
	if err != nil {
		return empty, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO saved_views(workspace_id,object_id,query,layout,columns,group_by)
		VALUES($1,$2,$3,$4,$5,$6)
		ON CONFLICT(workspace_id,object_id) DO UPDATE SET
			query=EXCLUDED.query, layout=EXCLUDED.layout, columns=EXCLUDED.columns,
			group_by=CASE WHEN $7 THEN EXCLUDED.group_by ELSE saved_views.group_by END`,
		w, id, string(query), in.Layout, pq.Array(in.Columns), groupBy, in.GroupBy != nil)
	if err != nil {
		return empty, err
	}
	return readView(ctx, tx, w, id)
}
func registerQueryRoutes(mux *http.ServeMux, db *sql.DB) {
	const prefix = "/v1/workspaces/{workspace}"
	registerEndpoint(mux, db, "POST "+prefix+"/query", false, 200, func(r *http.Request, tx *sql.Tx, _ string, raw json.RawMessage) (any, error) {
		var req queryRequest
		if err := decodeInput(raw, &req); err != nil {
			return nil, err
		}
		return runObjectQuery(r.Context(), tx, r.PathValue("workspace"), req.Query, req.pageOptions)
	})
	registerEndpoint(mux, db, "POST "+prefix+"/views", true, 201, saveView)
	registerEndpoint(mux, db, "POST "+prefix+"/databases", true, 201, createDatabase)
	registerEndpoint(mux, db, "PATCH "+prefix+"/views/{id}", true, 200, saveView)
	registerEndpoint(mux, db, "GET "+prefix+"/views/{id}", false, 200, func(r *http.Request, tx *sql.Tx, _ string, _ json.RawMessage) (any, error) {
		return readView(r.Context(), tx, r.PathValue("workspace"), r.PathValue("id"))
	})
	registerEndpoint(mux, db, "POST "+prefix+"/views/{id}/run", false, 200, func(r *http.Request, tx *sql.Tx, _ string, raw json.RawMessage) (any, error) {
		var opts pageOptions
		if err := decodeInput(raw, &opts); err != nil {
			return nil, err
		}
		w := r.PathValue("workspace")
		v, err := readView(r.Context(), tx, w, r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		return runObjectQuery(r.Context(), tx, w, &v.Query, opts)
	})
}
