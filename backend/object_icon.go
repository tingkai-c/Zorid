package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"mime"
	"regexp"
	"unicode"
)

var lucideName = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func validEmojiIcon(value string) bool {
	if len(value) == 0 || len(value) > 64 {
		return false
	}
	var pictograph bool
	for _, r := range value {
		switch {
		case unicode.Is(unicode.So, r), r == '\u20e3':
			pictograph = true
		case r == '\u200d', r == '\ufe0e', r == '\ufe0f', r >= 0x1f3fb && r <= 0x1f3ff,
			r >= 0xe0020 && r <= 0xe007f, r >= '0' && r <= '9', r == '#', r == '*':
		default:
			return false
		}
	}
	return pictograph
}

var iconImageTypes = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/avif": true,
}

const iconImageLimit = 5 << 20

func validateObjectIcon(ctx context.Context, tx *sql.Tx, workspace string, raw json.RawMessage) (any, error) {
	if raw == nil || string(raw) == "null" {
		return nil, nil
	}
	var icon struct {
		Kind      string `json:"kind"`
		Value     string `json:"value,omitempty"`
		FileID    string `json:"fileId,omitempty"`
		VersionID string `json:"versionId,omitempty"`
	}
	invalid := fail(400, "invalid_icon", "Choose an emoji, a Lucide icon, or a workspace image up to 5 MiB")
	if decodeInput(raw, &icon) != nil {
		return nil, invalid
	}
	switch icon.Kind {
	case "emoji", "lucide":
		if icon.FileID != "" || icon.VersionID != "" {
			return nil, invalid
		}
		if icon.Kind == "emoji" && !validEmojiIcon(icon.Value) ||
			icon.Kind == "lucide" && (len(icon.Value) > 64 || !lucideName.MatchString(icon.Value)) {
			return nil, invalid
		}
	case "image":
		if icon.Value != "" || !uuidPattern.MatchString(icon.FileID) || !uuidPattern.MatchString(icon.VersionID) {
			return nil, invalid
		}
		version, err := readFileVersion(ctx, tx, workspace, icon.FileID, icon.VersionID)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, invalid
		}
		if err != nil {
			return nil, err
		}
		mediaType, _, _ := mime.ParseMediaType(version.ContentType)
		if !iconImageTypes[mediaType] || version.Size == 0 || version.Size > iconImageLimit {
			return nil, invalid
		}
	default:
		return nil, invalid
	}
	normalized, err := json.Marshal(icon)
	return string(normalized), err
}
