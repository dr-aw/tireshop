// Command backup runs once per Cloud Run execution. No DB output or HTTP
// response body is ever included in the job log.
package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"filippo.io/age"
)

const (
	tokenURL  = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
	bucketURL = "https://storage.googleapis.com/tireshop-513806-aiven-backups/postgres/"
)

var executionName = regexp.MustCompile(`^tireshop-backup-[a-z0-9-]{1,48}$`)
var header = regexp.MustCompile(`^tireshop-v1(\|[0-9]+){9}\nPGDMP`)

// Capture only the prefix needed to check the plaintext format, in memory.
type prefix []byte

func (p *prefix) Write(b []byte) (int, error) {
	*p = append(*p, b[:min(len(b), cap(*p)-len(*p))]...)
	return len(b), nil
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
	defer cancel()
	client := &http.Client{
		Transport:     &http.Transport{}, // no ambient proxy for metadata or authenticated PUTs
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	// GNU timeout terminates the whole export process group, including pg_dump.
	dump := exec.CommandContext(ctx, "timeout", "-k", "5s", "240s", "bash", "export.sh")
	if err := run(ctx, client, dump, os.Getenv("CLOUD_RUN_EXECUTION"), os.Getenv("AGE_RECIPIENT")); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println("tireshop_backup_uploaded")
}

func run(ctx context.Context, client *http.Client, dump *exec.Cmd, execution, key string) error {
	recipients, err := age.ParseRecipients(strings.NewReader(key))
	if err != nil || len(recipients) != 1 || !executionName.MatchString(execution) {
		return errors.New("invalid backup configuration")
	}
	// Stage only ciphertext in the instance's in-memory filesystem. Never
	// commit the prefix of a failed or timed-out dump as a storage object.
	file, err := os.CreateTemp("", "backup-*.age")
	if err != nil {
		return errors.New("backup staging failed")
	}
	defer os.Remove(file.Name())
	defer file.Close()
	checksum := crc32.New(crc32.MakeTable(crc32.Castagnoli))
	encrypted, err := age.Encrypt(io.MultiWriter(file, checksum), recipients[0])
	if err != nil {
		return errors.New("backup encryption failed")
	}
	start := make(prefix, 0, 512)
	dump.Stdout = io.MultiWriter(encrypted, &start)
	if dump.Run() != nil || encrypted.Close() != nil {
		return errors.New("database export or encryption failed")
	}
	size, err := file.Seek(0, io.SeekCurrent)
	if err != nil || !header.Match(start) {
		return errors.New("incomplete export")
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return errors.New("backup staging failed")
	}
	token, err := accessToken(ctx, client)
	if err != nil {
		return err
	}
	// Cloud Storage XML API checks the precondition and CRC32C before committing.
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, bucketURL+execution+".age", io.LimitReader(file, size))
	if err != nil {
		return errors.New("invalid upload configuration")
	}
	req.ContentLength = size
	req.Header.Set("Date", time.Now().UTC().Format(http.TimeFormat))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-Goog-If-Generation-Match", "0")
	req.Header.Set("X-Goog-Hash", "crc32c="+base64.StdEncoding.EncodeToString(checksum.Sum(nil)))
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("backup upload failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("backup upload rejected (HTTP %d)", resp.StatusCode)
	}
	return nil
}

func accessToken(ctx context.Context, client *http.Client) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, tokenURL, nil)
	if err != nil {
		return "", errors.New("invalid metadata endpoint")
	}
	req.Header.Set("Metadata-Flavor", "Google")
	resp, err := client.Do(req)
	if err != nil {
		return "", errors.New("metadata unavailable")
	}
	defer resp.Body.Close()
	var token struct {
		AccessToken string `json:"access_token"`
	}
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Metadata-Flavor") != "Google" ||
		json.NewDecoder(io.LimitReader(resp.Body, 32768)).Decode(&token) != nil || token.AccessToken == "" {
		return "", errors.New("backup identity unavailable")
	}
	return token.AccessToken, nil
}
