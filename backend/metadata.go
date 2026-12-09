package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/lib/pq"
)

type detailedObject struct {
	object
	Kind             string          `json:"kind"`
	Properties       json.RawMessage `json:"properties"`
	Columns          []string        `json:"columns"`
	Collections      []string        `json:"collections"`
	PropertyVersions json.RawMessage `json:"propertyVersions"`
	Icon             json.RawMessage `json:"icon,omitempty"`
}

const detailFields = "o.id, o.workspace_id, o.title, o.version, o.kind, o.properties, o.columns, o.collections, o.property_versions, o.icon"

func scanDetailed(row scanner) (detailedObject, error) {
	var o detailedObject
	var icon []byte
	err := row.Scan(&o.ID, &o.WorkspaceID, &o.Title, &o.Version, &o.Kind, &o.Properties, pq.Array(&o.Columns), pq.Array(&o.Collections), &o.PropertyVersions, &icon)
	o.Icon = icon
	return o, err
}

func readDetailed(ctx context.Context, tx *sql.Tx, ws, id string) (detailedObject, error) {
	if !uuidPattern.MatchString(id) {
		return detailedObject{}, fail(404, "not_found", "Object not found")
	}
	o, err := scanDetailed(tx.QueryRowContext(ctx, "SELECT "+detailFields+" FROM object_details o WHERE o.workspace_id=$1 AND o.id=$2", ws, id))
	if errors.Is(err, sql.ErrNoRows) {
		err = fail(404, "not_found", "Object not found")
	}
	return o, err
}

func getObject(r *http.Request, tx *sql.Tx, actor string, raw json.RawMessage) (any, error) {
	return readDetailed(r.Context(), tx, r.PathValue("workspace"), r.PathValue("id"))
}

func validTitle(title string) bool {
	return strings.TrimSpace(title) != "" && !strings.ContainsRune(title, 0)
}

func createObject(r *http.Request, tx *sql.Tx, actor string, raw json.RawMessage) (any, error) {
	var in struct {
		Title, Kind string
		Properties  map[string]json.RawMessage
		Collections []string
	}
	if err := decodeInput(raw, &in); err != nil {
		return nil, err
	}
	if !validTitle(in.Title) {
		return nil, fail(400, "invalid_title", "Provide a nonempty title")
	}
	if in.Kind == "" {
		in.Kind = "document"
	}
	if in.Kind != "document" && in.Kind != "collection" && in.Kind != "file" {
		return nil, fail(400, "invalid_kind", "Expected document, file or collection")
	}
	ws := r.PathValue("workspace")
	var id string
	err := tx.QueryRowContext(r.Context(), "INSERT INTO objects(workspace_id,title,kind) VALUES($1,$2,$3) RETURNING id", ws, in.Title, in.Kind).Scan(&id)
	if err != nil {
		return nil, err
	}
	if len(in.Collections) > 0 {
		if err := replaceRefs(r.Context(), tx, ws, id, "", in.Collections); err != nil {
			return nil, err
		}
	}
	if len(in.Properties) > 0 {
		revisions, err := writeObjectProperties(r.Context(), tx, ws, id, 1, in.Properties)
		if err != nil {
			return nil, err
		}
		if _, err = tx.ExecContext(r.Context(), "UPDATE objects SET property_versions=$3::jsonb WHERE workspace_id=$1 AND id=$2", ws, id, string(revisions)); err != nil {
			return nil, err
		}
	}
	return readDetailed(r.Context(), tx, ws, id)
}

type objectPatch struct {
	Version     int64                      `json:"version"`
	Icon        json.RawMessage            `json:"icon"`
	Title       *string                    `json:"title"`
	Properties  map[string]json.RawMessage `json:"properties"`
	Columns     *[]string                  `json:"columns"`
	Collections *[]string                  `json:"collections"`
}

func patchObject(r *http.Request, tx *sql.Tx, actor string, raw json.RawMessage) (any, error) {
	var in objectPatch
	if err := decodeInput(raw, &in); err != nil {
		return nil, err
	}
	if in.Version < 1 {
		return nil, fail(400, "invalid_version", "Provide a positive version")
	}
	if in.Title == nil && len(in.Properties) == 0 && in.Columns == nil && in.Collections == nil && in.Icon == nil {
		return nil, fail(400, "invalid_request", "Provide fields to update")
	}
	if in.Title != nil && !validTitle(*in.Title) {
		return nil, fail(400, "invalid_title", "Provide a nonempty title")
	}
	ctx := r.Context()
	ws, id := r.PathValue("workspace"), r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		return nil, fail(404, "not_found", "Object not found")
	}
	var kind string
	var version int64
	err := tx.QueryRowContext(ctx, "SELECT kind,version FROM objects WHERE workspace_id=$1 AND id=$2 FOR NO KEY UPDATE", ws, id).Scan(&kind, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fail(404, "not_found", "Object not found")
	}
	if err != nil {
		return nil, err
	}
	if version != in.Version {
		return nil, fail(409, "version_conflict", "Object changed; reload before retrying")
	}
	icon, err := validateObjectIcon(ctx, tx, ws, in.Icon)
	if err != nil {
		return nil, err
	}
	if in.Columns != nil {
		if kind != "collection" {
			return nil, fail(400, "invalid_columns", "Columns require a collection")
		}
		seen := map[string]bool{}
		for _, col := range *in.Columns {
			p, err := propertyByID(ctx, tx, ws, col)
			if err != nil {
				return nil, err
			}
			if seen[p.ID] {
				return nil, invalidField(col, "duplicate column")
			}
			seen[p.ID] = true
		}
		if _, err = tx.ExecContext(ctx, "UPDATE objects SET columns=$3 WHERE workspace_id=$1 AND id=$2", ws, id, pq.Array(*in.Columns)); err != nil {
			return nil, err
		}
	}
	if in.Collections != nil {
		if err = replaceRefs(ctx, tx, ws, id, "", *in.Collections); err != nil {
			return nil, err
		}
	}
	revisions, err := writeObjectProperties(ctx, tx, ws, id, version+1, in.Properties)
	if err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE objects SET title=coalesce($3,title),version=version+1,property_versions=property_versions || $4::jsonb,icon=CASE WHEN $5::bool THEN $6::jsonb ELSE icon END WHERE workspace_id=$1 AND id=$2", ws, id, in.Title, string(revisions), in.Icon != nil, icon); err != nil {
		return nil, err
	}
	return readDetailed(ctx, tx, ws, id)
}

func writeObjectProperties(ctx context.Context, tx *sql.Tx, ws, id string, version int64, properties map[string]json.RawMessage) ([]byte, error) {
	fieldVersions := make(map[string]int64, len(properties))
	for field, val := range properties {
		field = strings.ToLower(field)
		if _, seen := fieldVersions[field]; seen {
			return nil, invalidField(field, "duplicate property ID")
		}
		fieldVersions[field] = version
		if err := writeValue(ctx, tx, ws, id, field, val); err != nil {
			return nil, err
		}
	}
	return json.Marshal(fieldVersions)
}

func writeValue(ctx context.Context, tx *sql.Tx, ws, id, field string, val json.RawMessage) error {
	p, err := propertyByID(ctx, tx, ws, field)
	if err != nil {
		return err
	}
	clear := string(val) == "null"
	var refs []string
	if !clear {
		refs, err = checkValues(p, val)
		if err != nil {
			return err
		}
	}
	if p.ValueType == "reference" {
		if err := replaceRefs(ctx, tx, ws, id, p.ID, refs); err != nil {
			return err
		}
		if !p.Multiple {
			return nil
		}
		// The edge table represents actual targets. A marker preserves the difference
		// between an explicitly empty list and an unset multi-reference property.
		val = json.RawMessage("[]")
	}
	if clear {
		_, err = tx.ExecContext(ctx, "UPDATE objects SET properties=properties-$3::text WHERE workspace_id=$1 AND id=$2", ws, id, p.ID)
	} else {
		_, err = tx.ExecContext(ctx, "UPDATE objects SET properties=jsonb_set(properties,ARRAY[$3::text],$4::jsonb) WHERE workspace_id=$1 AND id=$2", ws, id, p.ID, string(val))
	}
	var pgErr *pq.Error
	if errors.As(err, &pgErr) && (pgErr.Code == "22003" || pgErr.Code == "22P05") {
		return invalidField(p.ID, "value is outside the supported range")
	}
	return err
}

func replaceRefs(ctx context.Context, tx *sql.Tx, ws, id, field string, targets []string) error {
	var property any
	if field != "" {
		property = field
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM object_references WHERE workspace_id=$1 AND object_id=$2 AND property_id IS NOT DISTINCT FROM $3::uuid", ws, id, property)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	for pos, target := range targets {
		target = strings.ToLower(target)
		if !uuidPattern.MatchString(target) || seen[target] {
			return invalidField(field, "invalid or duplicate reference target")
		}
		seen[target] = true
		var kind string
		err := tx.QueryRowContext(ctx, "SELECT kind FROM objects WHERE workspace_id=$1 AND id=$2", ws, target).Scan(&kind)
		if errors.Is(err, sql.ErrNoRows) {
			return invalidField(field, "unknown reference target")
		}
		if err != nil {
			return err
		}
		if field == "" && kind != "collection" {
			return fail(400, "invalid_collection", "Target is not a collection")
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO object_references(workspace_id,object_id,property_id,target_id,position) VALUES ($1,$2,$3,$4,$5)", ws, id, property, target, pos)
		if err != nil {
			return err
		}
	}
	return nil
}
