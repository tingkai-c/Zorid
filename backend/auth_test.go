package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func sessionTestIssuer(t *testing.T) (*sessionVerifier, func(jwt.RegisteredClaims) string) {
	t.Helper()
	pub, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kid": "test", "kty": "OKP", "crv": "Ed25519", "x": base64.RawURLEncoding.EncodeToString(pub),
		}}})
	}))
	t.Cleanup(jwks.Close)
	verifier := &sessionVerifier{
		issuer: "https://auth.example.com", audience: "https://auth.example.com", jwksURL: jwks.URL, client: jwks.Client(),
	}
	return verifier, func(claims jwt.RegisteredClaims) string {
		t.Helper()
		token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, claims)
		token.Header["kid"] = "test"
		raw, err := token.SignedString(private)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
}

func sessionTestClaims(v *sessionVerifier) jwt.RegisteredClaims {
	return jwt.RegisteredClaims{
		Issuer: v.issuer, Audience: jwt.ClaimStrings{v.audience},
		Subject: "eee2f58d-e1fd-40ba-9646-47acbf79a004", ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Minute)),
	}
}

func TestVerifySessionJWT(t *testing.T) {
	verifier, sign := sessionTestIssuer(t)
	claims := sessionTestClaims(verifier)
	ctx := context.Background()
	valid := sign(claims)
	identity, err := verifier.verify(ctx, valid)
	if err != nil || identity.subject != claims.Subject || identity.issuer != claims.Issuer {
		t.Fatalf("valid session token returned %+v, %v", identity, err)
	}
	for name, change := range map[string]func(*jwt.RegisteredClaims){
		"issuer":     func(c *jwt.RegisteredClaims) { c.Issuer = "https://other.example.com" },
		"audience":   func(c *jwt.RegisteredClaims) { c.Audience = jwt.ClaimStrings{"another-api"} },
		"expired":    func(c *jwt.RegisteredClaims) { c.ExpiresAt = jwt.NewNumericDate(time.Now().Add(-time.Minute)) },
		"missingExp": func(c *jwt.RegisteredClaims) { c.ExpiresAt = nil },
		"subject":    func(c *jwt.RegisteredClaims) { c.Subject = "" },
	} {
		t.Run(name, func(t *testing.T) {
			invalid := claims
			change(&invalid)
			if _, err := verifier.verify(ctx, sign(invalid)); err == nil {
				t.Fatal("invalid token was accepted")
			}
		})
	}
	tampered := strings.Split(valid, ".")
	signature, _ := base64.RawURLEncoding.DecodeString(tampered[2])
	signature[0] ^= 1
	tampered[2] = base64.RawURLEncoding.EncodeToString(signature)
	if _, err := verifier.verify(ctx, strings.Join(tampered, ".")); err == nil {
		t.Fatal("invalid signature was accepted")
	}
}

func TestSessionPersonalWorkspace(t *testing.T) {
	db := newTestDatabase(t)
	verifier, sign := sessionTestIssuer(t)
	claims := sessionTestClaims(verifier)
	token := sign(claims)
	handler := newAPIWithSessions(db, verifier)
	call := func(method, path, body, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", "create-by-session")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, req)
		return response
	}
	responses := make(chan *httptest.ResponseRecorder, 8)
	for range cap(responses) {
		go func() { responses <- call("GET", "/v1/me", "", token) }()
	}
	var profile sessionProfile
	for range cap(responses) {
		response := <-responses
		var got sessionProfile
		err := json.NewDecoder(response.Body).Decode(&got)
		if response.Code != http.StatusOK || err != nil || got.ActorID == "" || got.WorkspaceID == "" {
			t.Fatalf("expected profile, got %d %+v, %v", response.Code, got, err)
		}
		if profile != (sessionProfile{}) && profile != got {
			t.Fatalf("concurrent sign-ins produced different profiles: %+v and %+v", profile, got)
		}
		profile = got
	}
	path := "/v1/workspaces/" + profile.WorkspaceID + "/objects"
	response := call("POST", path, `{"title":"Session object"}`, token)
	if response.Code != http.StatusCreated {
		t.Fatalf("session user could not write to own workspace: %d %s", response.Code, response.Body)
	}
	claims.Subject = "eee2f58d-e1fd-40ba-9646-47acbf79a005"
	other := sign(claims)
	if response := call("GET", "/v1/me", "", other); response.Code != http.StatusOK {
		t.Fatalf("second session sign-in failed: %d %s", response.Code, response.Body)
	}
	if response := call("POST", path, `{"title":"Unauthorized object"}`, other); response.Code != http.StatusForbidden {
		t.Fatalf("session user could write to another user's workspace: %d %s", response.Code, response.Body)
	}
	agent, err := provision(context.Background(), db, profile.WorkspaceID, "session-test-agent", "agent", "writer")
	if err != nil {
		t.Fatal(err)
	}
	if response := call("POST", path, `{"title":"Agent object"}`, agent.Token); response.Code != http.StatusCreated {
		t.Fatalf("provisioned agent authentication failed: %d %s", response.Code, response.Body)
	}
	if _, err := db.Exec("UPDATE memberships SET role='reader' WHERE actor_id=$1 AND workspace_id=$2", profile.ActorID, profile.WorkspaceID); err != nil {
		t.Fatal(err)
	}
	if response := call("GET", "/v1/me", "", token); response.Code != http.StatusOK {
		t.Fatalf("session profile unavailable to reader: %d %s", response.Code, response.Body)
	}
	if response := call("POST", path, `{"title":"Read-only session object"}`, token); response.Code != http.StatusForbidden {
		t.Fatalf("reader session user could write to own workspace: %d %s", response.Code, response.Body)
	}
}
