package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

type propertyDef struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ValueType string `json:"valueType"`
	Multiple  bool   `json:"multiple"`
	Version   int64  `json:"version"`
}

type scanner interface{ Scan(...any) error }

const propertyFields = "id,name,value_type,multiple,version"

func scanProperty(row scanner) (propertyDef, error) {
	var p propertyDef
	err := row.Scan(&p.ID, &p.Name, &p.ValueType, &p.Multiple, &p.Version)
	return p, err
}

func propertyByID(ctx context.Context, tx *sql.Tx, ws, id string) (propertyDef, error) {
	if !uuidPattern.MatchString(id) {
		return propertyDef{}, invalidField(id, "unknown field")
	}
	p, err := scanProperty(tx.QueryRowContext(ctx, "SELECT "+propertyFields+" FROM property_definitions WHERE workspace_id=$1 AND id=$2", ws, id))
	if errors.Is(err, sql.ErrNoRows) {
		return p, invalidField(id, "unknown field")
	}
	return p, err
}

func listProperties(r *http.Request, tx *sql.Tx, actor string, raw json.RawMessage) (any, error) {
	rows, err := tx.QueryContext(r.Context(), "SELECT "+propertyFields+" FROM property_definitions WHERE workspace_id=$1 ORDER BY name,id", r.PathValue("workspace"))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []propertyDef{}
	for rows.Next() {
		p, err := scanProperty(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return map[string]any{"items": out}, rows.Err()
}

func createProperty(r *http.Request, tx *sql.Tx, actor string, raw json.RawMessage) (any, error) {
	var in struct {
		Name      string
		ValueType string
		Multiple  bool
	}
	if err := decodeInput(raw, &in); err != nil {
		return nil, err
	}
	if strings.TrimSpace(in.Name) == "" || strings.ContainsRune(in.Name, 0) {
		return nil, fail(400, "invalid_name", "Provide a property name")
	}
	switch in.ValueType {
	case "text", "date", "number", "boolean", "reference":
	default:
		return nil, fail(400, "invalid_type", "Expected text, date, number, boolean or reference")
	}
	return scanProperty(tx.QueryRowContext(r.Context(), "INSERT INTO property_definitions(workspace_id,name,value_type,multiple) VALUES ($1,$2,$3,$4) RETURNING "+propertyFields, r.PathValue("workspace"), in.Name, in.ValueType, in.Multiple))
}

func renameProperty(r *http.Request, tx *sql.Tx, actor string, raw json.RawMessage) (any, error) {
	var in struct {
		Name    string
		Version int64
	}
	if err := decodeInput(raw, &in); err != nil {
		return nil, err
	}
	if in.Version < 1 || strings.TrimSpace(in.Name) == "" || strings.ContainsRune(in.Name, 0) {
		return nil, fail(400, "invalid_request", "Provide a name and a positive version")
	}
	ws, id := r.PathValue("workspace"), r.PathValue("property")
	if _, err := propertyByID(r.Context(), tx, ws, id); err != nil {
		return nil, err
	}
	p, err := scanProperty(tx.QueryRowContext(r.Context(), "UPDATE property_definitions SET name=$3,version=version+1 WHERE workspace_id=$1 AND id=$2 AND version=$4 RETURNING "+propertyFields, ws, id, in.Name, in.Version))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fail(409, "version_conflict", "Property changed; reload before retrying")
	}
	return p, err
}

func checkValues(p propertyDef, raw json.RawMessage) ([]string, error) {
	var values []json.RawMessage
	if p.Multiple {
		if len(raw) == 0 || raw[0] != '[' || json.Unmarshal(raw, &values) != nil {
			return nil, invalidField(p.ID, "expected an array")
		}
	} else {
		values = []json.RawMessage{raw}
	}
	refs := []string{}
	for _, v := range values {
		var s string
		switch p.ValueType {
		case "text", "date", "reference":
			if len(v) == 0 || v[0] != '"' || json.Unmarshal(v, &s) != nil || strings.ContainsRune(s, 0) {
				return nil, invalidField(p.ID, "expected a string")
			}
			if p.ValueType == "date" {
				if _, err := time.Parse("2006-01-02", s); err != nil {
					return nil, invalidField(p.ID, "expected YYYY-MM-DD")
				}
			}
			if p.ValueType == "reference" {
				if !uuidPattern.MatchString(s) {
					return nil, invalidField(p.ID, "expected object ID")
				}
				refs = append(refs, strings.ToLower(s))
			}
		case "number":
			if len(v) == 0 || (v[0] != '-' && (v[0] < '0' || v[0] > '9')) {
				return nil, invalidField(p.ID, "expected a number")
			}
		case "boolean":
			if string(v) != "true" && string(v) != "false" {
				return nil, invalidField(p.ID, "expected a boolean")
			}
		}
	}
	return refs, nil
}
