package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const deviceClientID = "zorid-cli"

type identity struct {
	WorkspaceID string `json:"workspaceId"`
	ActorID     string `json:"actorId"`
}

type loginSession struct {
	APIURL  string `json:"apiUrl"`
	AuthURL string `json:"authUrl"`
	Token   string `json:"sessionToken"`
	identity
}

func baseURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("provide an HTTP(S) base URL")
	}
	return u, nil
}

func secureLoginURL(u *url.URL) bool {
	return u.Scheme == "https" || (u.Scheme == "http" && (strings.EqualFold(u.Hostname(), "localhost") || net.ParseIP(u.Hostname()).IsLoopback()))
}

func validUserCode(code string) bool {
	return code != "" && strings.IndexFunc(code, func(r rune) bool {
		return !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-')
	}) == -1
}

func sessionPath(getenv func(string) string) (string, error) {
	dir := getenv("XDG_CONFIG_HOME")
	if !filepath.IsAbs(dir) {
		var err error
		dir, err = os.UserConfigDir()
		if err != nil {
			return "", err
		}
	}
	return filepath.Join(dir, "zorid", "session.json"), nil
}

func readSession(getenv func(string) string) (loginSession, error) {
	var session loginSession
	path, err := sessionPath(getenv)
	if err != nil {
		return session, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return session, err
	}
	if !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return session, errors.New("session file must be regular and private")
	}
	file, err := os.Open(path)
	if err != nil {
		return session, err
	}
	defer file.Close()
	err = json.NewDecoder(io.LimitReader(file, 64<<10)).Decode(&session)
	if err != nil || session.Token == "" || !validSegment(session.WorkspaceID) {
		return loginSession{}, errors.New("invalid session file")
	}
	return session, nil
}

func saveSession(getenv func(string) string, session loginSession) error {
	path, err := sessionPath(getenv)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".session-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err := json.NewEncoder(file).Encode(session); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

func loginRequest(ctx context.Context, client *http.Client, method string, endpoint *url.URL, token string, payload map[string]string, result any) (int, error) {
	var body io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return 0, err
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), body)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Accept", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	noRedirect := *client
	noRedirect.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := noRedirect.Do(req)
	if err != nil {
		return 0, errors.New("authentication request did not complete")
	}
	defer resp.Body.Close()
	return resp.StatusCode, json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(result)
}

func sessionJWT(ctx context.Context, client *http.Client, auth *url.URL, sessionToken string) (string, error) {
	var result struct {
		Token string `json:"token"`
	}
	status, err := loginRequest(ctx, client, http.MethodGet, auth.JoinPath("api", "auth", "token"), sessionToken, nil, &result)
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return "", errors.New("login session expired or was revoked. Run zorid login again")
	case status != http.StatusOK || err != nil || result.Token == "":
		return "", errors.New("could not obtain an API token from the authentication server")
	}
	return result.Token, nil
}

func pollDevice(ctx context.Context, client *http.Client, auth *url.URL, code string, interval time.Duration) (string, error) {
	endpoint := auth.JoinPath("api", "auth", "device", "token")
	payload := map[string]string{
		"grant_type":  "urn:ietf:params:oauth:grant-type:device_code",
		"device_code": code,
		"client_id":   deviceClientID,
	}
	timer := time.NewTimer(interval)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
		case <-timer.C:
			var response struct {
				AccessToken string `json:"access_token"`
				Error       string `json:"error"`
			}
			status, err := loginRequest(ctx, client, http.MethodPost, endpoint, "", payload, &response)
			if ctx.Err() == nil {
				switch {
				case status == http.StatusOK && err == nil && response.AccessToken != "":
					return response.AccessToken, nil
				case err == nil && response.Error == "access_denied":
					return "", errors.New("device authorization was denied")
				case err == nil && response.Error == "expired_token":
					return "", errors.New("device code expired. Run zorid login again")
				case err == nil && response.Error == "slow_down":
					interval += 5 * time.Second
				case err == nil && response.Error == "authorization_pending":
				default:
					return "", errors.New("could not complete device authorization")
				}
				timer.Reset(interval)
				continue
			}
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "", errors.New("device code expired. Run zorid login again")
		}
		return "", errors.New("device authorization was canceled")
	}
}

func runLogin(ctx context.Context, args []string, getenv func(string) string, client *http.Client, out, errOut io.Writer) int {
	flags := flag.NewFlagSet("login", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	if err := flags.Parse(args); err == flag.ErrHelp {
		fmt.Fprintln(out, "zorid login\n\nSet ZORID_API_URL and, if separate, ZORID_AUTH_URL.")
		return 0
	} else if err != nil || flags.NArg() != 0 {
		return fail(errOut, 2, "invalid_arguments", "usage: zorid login")
	}
	api, err := baseURL(zoridEnv(getenv, "API_URL"))
	if err != nil || !secureLoginURL(api) {
		return fail(errOut, 2, "invalid_arguments", "set ZORID_API_URL to an HTTPS or loopback HTTP base URL")
	}
	auth := api
	if raw := zoridEnv(getenv, "AUTH_URL"); raw != "" {
		auth, err = baseURL(raw)
		if err != nil || !secureLoginURL(auth) {
			return fail(errOut, 2, "invalid_arguments", "set ZORID_AUTH_URL to an HTTPS or loopback HTTP base URL")
		}
	}
	var device struct {
		DeviceCode      string `json:"device_code"`
		UserCode        string `json:"user_code"`
		VerificationURI string `json:"verification_uri"`
		ExpiresIn       int    `json:"expires_in"`
		Interval        int    `json:"interval"`
	}
	status, err := loginRequest(ctx, client, http.MethodPost, auth.JoinPath("api", "auth", "device", "code"), "", map[string]string{"client_id": deviceClientID}, &device)
	if status != http.StatusOK || err != nil || device.DeviceCode == "" || !validUserCode(device.UserCode) || device.ExpiresIn < 1 || int64(device.ExpiresIn) > math.MaxInt64/int64(time.Second) || device.Interval < 0 || device.Interval > device.ExpiresIn {
		return fail(errOut, 1, "authentication_error", "could not obtain a device code from the authentication server")
	}
	verify, err := auth.Parse(device.VerificationURI)
	if err != nil || device.VerificationURI == "" || verify.Hostname() == "" || verify.User != nil || !secureLoginURL(verify) || strings.ContainsAny(device.VerificationURI, "\r\n\x1b") {
		return fail(errOut, 1, "authentication_error", "authentication server returned an invalid verification URL")
	}
	if _, err := fmt.Fprintf(errOut, "Open %s\nEnter code %s\n", verify, device.UserCode); err != nil {
		return fail(errOut, 1, "output_error", "could not print the device login instructions")
	}
	interval := time.Duration(device.Interval) * time.Second
	if interval == 0 {
		interval = 5 * time.Second
	}
	pollCtx, cancel := context.WithTimeout(ctx, time.Duration(device.ExpiresIn)*time.Second)
	defer cancel()
	sessionToken, err := pollDevice(pollCtx, client, auth, device.DeviceCode, interval)
	if err != nil {
		return fail(errOut, 1, "authentication_error", err.Error())
	}
	jwt, err := sessionJWT(ctx, client, auth, sessionToken)
	if err != nil {
		return fail(errOut, 1, "authentication_error", err.Error())
	}
	var who identity
	status, err = loginRequest(ctx, client, http.MethodGet, api.JoinPath("v1", "me"), jwt, nil, &who)
	if status != http.StatusOK || err != nil || !validSegment(who.WorkspaceID) || who.ActorID == "" {
		return fail(errOut, 1, "authentication_error", "could not resolve your workspace and actor from the API")
	}
	if err := saveSession(getenv, loginSession{APIURL: api.String(), AuthURL: auth.String(), Token: sessionToken, identity: who}); err != nil {
		return fail(errOut, 1, "configuration_error", "could not save the login session")
	}
	if err := json.NewEncoder(out).Encode(who); err != nil {
		return fail(errOut, 1, "output_error", "could not write the login response")
	}
	return 0
}
