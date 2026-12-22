package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"hash/crc32"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"

	"filippo.io/age"
)

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestBackup(t *testing.T) {
	const name = "tireshop-backup-bk42z"
	key, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	data := []byte("tireshop-v1|16|12|1|0|0|0|0|0|0\nPGDMP" + strings.Repeat("synthetic", 30000))
	for _, tc := range []struct {
		name, script  string
		token, upload int
	}{
		{"success", "cat", 200, 200},
		{"already exists", "cat", 200, 412},
		{"forbidden", "cat", 200, 403},
		{"missing identity", "cat", 403, 0},
		{"truncated pg_dump", "cat; echo sensitive >&2; exit 1", 0, 0},
		{"empty pg_dump", "true", 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("TMPDIR", dir)
			dump := exec.Command("sh", "-c", tc.script)
			dump.Stdin = bytes.NewReader(data)
			var tokenCalls, uploads int
			client := &http.Client{Transport: transport(func(req *http.Request) (*http.Response, error) {
				response := &http.Response{Header: http.Header{}, Body: io.NopCloser(strings.NewReader("sensitive"))}
				switch req.URL.String() {
				case tokenURL:
					tokenCalls++
					if req.Method != "GET" || req.Header.Get("Metadata-Flavor") != "Google" {
						t.Fatal("invalid identity request")
					}
					response.StatusCode = tc.token
					response.Header.Set("Metadata-Flavor", "Google")
					response.Body = io.NopCloser(strings.NewReader(`{"access_token":"synthetic"}`))
				case bucketURL + name + ".age":
					uploads++
					if req.Method != "PUT" || req.Header.Get("X-Goog-If-Generation-Match") != "0" ||
						req.Header.Get("Authorization") != "Bearer synthetic" {
						t.Fatal("not an authenticated conditional insert")
					}
					body, err := io.ReadAll(req.Body)
					if err != nil || int64(len(body)) != req.ContentLength || bytes.Contains(body, []byte("synthetic")) {
						t.Fatal("unexpected upload payload")
					}
					sum := crc32.Checksum(body, crc32.MakeTable(crc32.Castagnoli))
					if req.Header.Get("X-Goog-Hash") != "crc32c="+base64.StdEncoding.EncodeToString(binary.BigEndian.AppendUint32(nil, sum)) {
						t.Fatal("invalid CRC32C")
					}
					reader, err := age.Decrypt(bytes.NewReader(body), key)
					if err != nil {
						t.Fatal(err)
					}
					got, err := io.ReadAll(reader)
					if err != nil || !bytes.Equal(got, data) {
						t.Fatal("restore stream does not match the snapshot")
					}
					response.StatusCode = tc.upload
				default:
					t.Fatal("unexpected network request")
				}
				return response, nil
			})}
			err := run(t.Context(), client, dump, name, key.Recipient().String())
			if (err == nil) != (tc.upload == 200) || (err != nil && strings.Contains(err.Error(), "sensitive")) {
				t.Fatal("unexpected status or unredacted error")
			}
			if tokenCalls > 1 || uploads > 1 || (tokenCalls == 1) != (tc.token > 0) || (uploads == 1) != (tc.upload > 0) {
				t.Fatal("unexpected request count")
			}
			if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
				t.Fatal("staging not cleaned")
			}
		})
	}
}

func TestRejectConfigBeforeExport(t *testing.T) {
	key, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range [][2]string{{"../other", key.Recipient().String()}, {"tireshop-backup-abc", "invalid"}} {
		cmd := exec.Command("true")
		if run(t.Context(), nil, cmd, args[0], args[1]) == nil || cmd.Process != nil {
			t.Fatal("invalid job ran the dump")
		}
	}
}
