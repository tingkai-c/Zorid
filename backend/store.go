package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/base64"
	"fmt"
	"io/fs"
	"strings"

	_ "github.com/lib/pq"
)

//go:embed migrations/*.sql
var migrations embed.FS

func migrate(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Serialize migration runners, including creation of the version table.
	if _, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(1539774117, 1)"); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"); err != nil {
		return err
	}
	names, err := fs.Glob(migrations, "migrations/*.sql")
	if err != nil {
		return err
	}
	for _, name := range names {
		var applied bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE name=$1)", name).Scan(&applied); err != nil {
			return err
		}
		if applied {
			continue
		}
		contents, err := migrations.ReadFile(name)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, string(contents)); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO schema_migrations(name) VALUES ($1)", name); err != nil {
			return err
		}
	}
	return tx.Commit()
}

type credential struct {
	WorkspaceID string `json:"workspaceId"`
	ActorID     string `json:"actorId"`
	Token       string `json:"token"`
}

func provision(ctx context.Context, db *sql.DB, workspace, actor, kind, role string) (credential, error) {
	if strings.TrimSpace(workspace) == "" || strings.Contains(workspace, "/") || strings.TrimSpace(actor) == "" || (kind != "user" && kind != "agent") || (role != "reader" && role != "writer") {
		return credential{}, fmt.Errorf("supply a workspace, actor, kind (user/agent), and role (reader/writer)")
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return credential{}, err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "INSERT INTO workspaces(id) VALUES ($1) ON CONFLICT DO NOTHING", workspace); err != nil {
		return credential{}, err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO actors(id,kind) VALUES ($1,$2) ON CONFLICT DO NOTHING", actor, kind); err != nil {
		return credential{}, err
	}
	var storedKind string
	if err = tx.QueryRowContext(ctx, "SELECT kind FROM actors WHERE id=$1", actor).Scan(&storedKind); err != nil {
		return credential{}, err
	}
	if storedKind != kind {
		return credential{}, fmt.Errorf("existing actor has a different kind")
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO memberships VALUES ($1,$2,$3) ON CONFLICT (workspace_id,actor_id) DO UPDATE SET role=EXCLUDED.role", workspace, actor, role); err != nil {
		return credential{}, err
	}
	var secret [32]byte
	if _, err = rand.Read(secret[:]); err != nil {
		return credential{}, err
	}
	token := base64.RawURLEncoding.EncodeToString(secret[:])
	digest := sha256.Sum256([]byte(token))
	if _, err = tx.ExecContext(ctx, "INSERT INTO credentials VALUES ($1,$2,$3)", digest[:], workspace, actor); err != nil {
		return credential{}, err
	}
	return credential{workspace, actor, token}, tx.Commit()
}
