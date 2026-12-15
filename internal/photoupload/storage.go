// Package photoupload owns the catalog's durable photo jobs.
package photoupload

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
)

const MaxBytes = 8 << 20

// Material originals expire independently of the gallery, even for identical bytes.
func OriginalKey(material bool, hash string) string {
	if material {
		return "materials/" + hash
	}
	return hash
}

func MaterialKey(hash string) string { return "media/v4/materials/" + hash + "/body-v1.webp" }

type Storage interface {
	SaveOriginal(context.Context, string, []byte) error
	Original(context.Context, string) ([]byte, error)
	SaveWebP(context.Context, string, []byte) error
	DeleteWebP(context.Context, string) error
	DeleteOriginal(context.Context, string) error
}

type objectStore struct {
	private, public string
	credentials     aws.Credentials
	client          *http.Client
	endpoint        string
}

// Configure returns nil when uploads have not been enabled on this deployment.
func Configure() (Storage, error) {
	private := os.Getenv("PHOTO_ORIGINAL_BUCKET")
	keyPath := os.Getenv("PHOTO_ACCESS_KEY_FILE")
	secretPath := os.Getenv("PHOTO_SECRET_KEY_FILE")
	if private == "" && keyPath == "" && secretPath == "" {
		return nil, nil
	}
	const public = "tireshop-product-media"
	if private == "" || private == public || strings.ContainsAny(private, "/\\?# ") {
		return nil, errors.New("invalid private PHOTO_ORIGINAL_BUCKET")
	}
	key, e := os.ReadFile(keyPath)
	if e != nil {
		return nil, errors.New("photo access key file unavailable")
	}
	secret, e := os.ReadFile(secretPath)
	if e != nil {
		return nil, errors.New("photo secret key file unavailable")
	}
	creds := aws.Credentials{AccessKeyID: strings.TrimSpace(string(key)), SecretAccessKey: strings.TrimSpace(string(secret))}
	if creds.AccessKeyID == "" || creds.SecretAccessKey == "" {
		return nil, errors.New("empty photo storage credentials")
	}
	return &objectStore{private: private, public: public, credentials: creds, endpoint: "https://storage.yandexcloud.net", client: &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (s *objectStore) request(ctx context.Context, method, bucket, key string, data []byte) (*http.Response, error) {
	u, e := url.Parse(s.endpoint)
	if e != nil {
		return nil, e
	}
	u.Path = "/" + bucket + "/" + key
	req, e := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	hash := sha256.Sum256(data)
	digest := hex.EncodeToString(hash[:])
	req.Header.Set("X-Amz-Content-Sha256", digest)
	if method == "PUT" && bucket == s.public {
		req.Header.Set("Content-Type", "image/webp")
		req.Header.Set("Cache-Control", "public,max-age=31536000,immutable")
	}
	e = v4.NewSigner().SignHTTP(ctx, s.credentials, req, digest, "s3", "ru-central1", time.Now(), func(o *v4.SignerOptions) { o.DisableURIPathEscaping = true })
	if e != nil {
		return nil, e
	}
	resp, e := s.client.Do(req)
	if e != nil {
		return nil, e
	}
	if method == http.MethodDelete && resp.StatusCode == http.StatusNotFound {
		var body struct{ Code string }
		if xml.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&body) == nil && body.Code == "NoSuchKey" {
			return resp, nil
		}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		resp.Body.Close()
		return nil, fmt.Errorf("storage HTTP %d", resp.StatusCode)
	}
	return resp, nil
}
func (s *objectStore) put(ctx context.Context, bucket, key string, data []byte) error {
	r, e := s.request(ctx, "PUT", bucket, key, data)
	if e != nil {
		return e
	}
	return r.Body.Close()
}
func (s *objectStore) SaveOriginal(ctx context.Context, hash string, data []byte) error {
	return s.put(ctx, s.private, "originals/"+hash, data)
}
func (s *objectStore) Original(ctx context.Context, hash string) ([]byte, error) {
	r, e := s.request(ctx, "GET", s.private, "originals/"+hash, nil)
	if e != nil {
		return nil, e
	}
	defer r.Body.Close()
	data, e := io.ReadAll(io.LimitReader(r.Body, MaxBytes+1))
	if len(data) > MaxBytes {
		return nil, errors.New("original too large")
	}
	return data, e
}
func (s *objectStore) SaveWebP(ctx context.Context, key string, data []byte) error {
	return s.put(ctx, s.public, key, data)
}

func (s *objectStore) DeleteWebP(ctx context.Context, key string) error {
	return s.delete(ctx, s.public, key)
}

func (s *objectStore) DeleteOriginal(ctx context.Context, hash string) error {
	return s.delete(ctx, s.private, "originals/"+hash)
}

func (s *objectStore) delete(ctx context.Context, bucket, key string) error {
	r, err := s.request(ctx, http.MethodDelete, bucket, key, nil)
	if err != nil {
		return err
	}
	return r.Body.Close()
}
