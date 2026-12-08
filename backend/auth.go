package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

type sessionIdentity struct {
	issuer  string
	subject string
}

type sessionIdentityKey struct{}

type sessionVerifier struct {
	issuer   string
	audience string
	jwksURL  string
	client   *http.Client

	mu          sync.Mutex
	keys        map[string]ed25519.PublicKey
	expires     time.Time
	nextRefresh time.Time
}

func sessionVerifierFromEnv() (*sessionVerifier, error) {
	issuer := zoridEnv("AUTH_ISSUER")
	audience := zoridEnv("AUTH_AUDIENCE")
	jwksURL := zoridEnv("AUTH_JWKS_URL")
	if issuer == "" && audience == "" && jwksURL == "" {
		return nil, nil
	}
	for _, raw := range []string{issuer, jwksURL} {
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") {
			return nil, fmt.Errorf("ZORID_AUTH_ISSUER and ZORID_AUTH_JWKS_URL must be absolute HTTP URLs")
		}
	}
	if audience == "" {
		audience = issuer
	}
	return &sessionVerifier{
		issuer: issuer, audience: audience, jwksURL: jwksURL,
		client: &http.Client{
			Timeout: 3 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

func (v *sessionVerifier) verify(ctx context.Context, raw string) (sessionIdentity, error) {
	claims := &jwt.RegisteredClaims{}
	_, err := jwt.ParseWithClaims(raw, claims, func(t *jwt.Token) (any, error) {
		kid, ok := t.Header["kid"].(string)
		if !ok || kid == "" {
			return nil, fmt.Errorf("session JWT has no key ID")
		}
		return v.key(ctx, kid)
	}, jwt.WithValidMethods([]string{"EdDSA"}), jwt.WithIssuer(v.issuer),
		jwt.WithAudience(v.audience), jwt.WithExpirationRequired())
	if err != nil || !uuidPattern.MatchString(claims.Subject) {
		return sessionIdentity{}, unauthorized()
	}
	return sessionIdentity{issuer: claims.Issuer, subject: claims.Subject}, nil
}

func (v *sessionVerifier) key(ctx context.Context, kid string) (ed25519.PublicKey, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	now := time.Now()
	if key := v.keys[kid]; key != nil && now.Before(v.expires) {
		return key, nil
	}
	if now.Before(v.nextRefresh) {
		return nil, fmt.Errorf("no cached session key for key ID")
	}
	// Unknown key IDs trigger a refresh for rotation. Bound refresh frequency
	// so requests with invented key IDs do not overload the Auth service.
	v.nextRefresh = now.Add(2 * time.Second)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, v.jwksURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := v.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("session JWKS returned status %d", resp.StatusCode)
	}
	var set struct {
		Keys []struct {
			ID    string `json:"kid"`
			Type  string `json:"kty"`
			Curve string `json:"crv"`
			Alg   string `json:"alg"`
			Use   string `json:"use"`
			X     string `json:"x"`
		} `json:"keys"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&set); err != nil {
		return nil, err
	}
	keys := make(map[string]ed25519.PublicKey)
	for _, jwk := range set.Keys {
		if jwk.ID == "" || jwk.Type != "OKP" || jwk.Curve != "Ed25519" ||
			(jwk.Alg != "" && jwk.Alg != "EdDSA") || (jwk.Use != "" && jwk.Use != "sig") {
			continue
		}
		x, err := base64.RawURLEncoding.DecodeString(jwk.X)
		if err != nil || len(x) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("invalid Ed25519 key in session JWKS")
		}
		if _, exists := keys[jwk.ID]; exists {
			return nil, fmt.Errorf("duplicate key ID in session JWKS")
		}
		keys[jwk.ID] = ed25519.PublicKey(x)
	}
	v.keys = keys
	v.expires = time.Now().Add(5 * time.Minute)
	if key := v.keys[kid]; key != nil {
		return key, nil
	}
	return nil, fmt.Errorf("session key ID not found")
}

func (v *sessionVerifier) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, ok := bearerToken(r.Header.Get("Authorization"))
		// Provisioned credentials are base64url-encoded random bytes. The
		// period separators identify JWTs without consulting the database.
		if v != nil && ok && strings.Count(token, ".") == 2 {
			identity, err := v.verify(r.Context(), token)
			if err != nil {
				writeAPIError(w, err)
				return
			}
			r = r.WithContext(context.WithValue(r.Context(), sessionIdentityKey{}, identity))
		}
		next.ServeHTTP(w, r)
	})
}

func bearerToken(auth string) (string, bool) {
	scheme, token, ok := strings.Cut(auth, " ")
	return token, ok && strings.EqualFold(scheme, "Bearer") && token != ""
}

func unauthorized() error {
	return fail(http.StatusUnauthorized, "unauthorized", "A valid bearer token is required")
}

type sessionProfile struct {
	ActorID     string `json:"actorId"`
	WorkspaceID string `json:"workspaceId"`
}

func registerSessionRoutes(mux *http.ServeMux, db *sql.DB) {
	mux.HandleFunc("GET /v1/me", func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		identity, ok := ctx.Value(sessionIdentityKey{}).(sessionIdentity)
		if !ok {
			writeAPIError(w, unauthorized())
			return
		}
		profile, err := loadOrCreateSessionProfile(ctx, db, identity)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		response, err := json.Marshal(profile)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSONResponse(w, http.StatusOK, response)
	})
}

func loadOrCreateSessionProfile(ctx context.Context, db *sql.DB, identity sessionIdentity) (sessionProfile, error) {
	const lookup = `SELECT actor_id, workspace_id FROM auth_identities WHERE issuer=$1 AND subject=$2`
	var profile sessionProfile
	err := db.QueryRowContext(ctx, lookup, identity.issuer, identity.subject).Scan(&profile.ActorID, &profile.WorkspaceID)
	if !errors.Is(err, sql.ErrNoRows) {
		return profile, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return profile, err
	}
	defer tx.Rollback()
	hash := sha256.Sum256([]byte(identity.issuer + "\x00" + identity.subject))
	if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock($1)", int64(binary.BigEndian.Uint64(hash[:8]))); err != nil {
		return profile, err
	}
	err = tx.QueryRowContext(ctx, lookup, identity.issuer, identity.subject).Scan(&profile.ActorID, &profile.WorkspaceID)
	if err == nil {
		return profile, tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return profile, err
	}
	id := hex.EncodeToString(hash[:])
	profile = sessionProfile{ActorID: "user-" + id, WorkspaceID: "personal-" + id}
	if _, err := tx.ExecContext(ctx, "INSERT INTO actors (id,kind) VALUES ($1,'user')", profile.ActorID); err != nil {
		return profile, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO workspaces (id) VALUES ($1)", profile.WorkspaceID); err != nil {
		return profile, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO memberships (actor_id,workspace_id,role) VALUES ($1,$2,'writer')", profile.ActorID, profile.WorkspaceID); err != nil {
		return profile, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO auth_identities (issuer,subject,actor_id,workspace_id) VALUES ($1,$2,$3,$4)", identity.issuer, identity.subject, profile.ActorID, profile.WorkspaceID); err != nil {
		return profile, err
	}
	return profile, tx.Commit()
}

func authorizeSession(ctx context.Context, tx *sql.Tx, identity sessionIdentity, workspace string, write bool) (string, error) {
	var actor, role string
	err := tx.QueryRowContext(ctx, `SELECT m.actor_id,m.role FROM auth_identities a
		JOIN memberships m ON m.actor_id=a.actor_id
		WHERE a.issuer=$1 AND a.subject=$2 AND m.workspace_id=$3 FOR SHARE OF m`, identity.issuer, identity.subject, workspace).Scan(&actor, &role)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && write && role != "writer") {
		return "", fail(http.StatusForbidden, "forbidden", "Permission denied")
	}
	return actor, err
}
