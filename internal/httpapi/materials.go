package httpapi

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/catalogdata"
	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
	"tireshop/internal/storefront"
)

type material struct {
	Slug        string         `json:"slug"`
	Title       string         `json:"title"`
	Summary     string         `json:"summary"`
	Body        string         `json:"body"`
	Version     int64          `json:"version"`
	Published   bool           `json:"published"`
	Pending     bool           `json:"pending"`
	PublishedAt *time.Time     `json:"published_at,omitempty"`
	Settings    jsontext.Value `json:"settings,omitempty"`
}

type materialActorKey struct{}

type materialRevision struct {
	Version   int64          `json:"version"`
	Actor     *string        `json:"actor"`
	CreatedAt *time.Time     `json:"created_at"`
	Action    string         `json:"action"`
	Summary   string         `json:"summary"`
	Title     string         `json:"title"`
	Body      string         `json:"body"`
	Settings  jsontext.Value `json:"settings,omitempty"`
}

var materialSlug = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func materialRoutes(mux *http.ServeMux, pool *pgxpool.Pool, protect func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/admin/materials", protect(func(w http.ResponseWriter, r *http.Request) {
		rows, err := pool.Query(r.Context(), `SELECT slug,title,summary,body,version,published IS NOT NULL,
            published IS NOT NULL AND (published->>'title',published->>'body',published->>'summary',published->'settings')
                IS DISTINCT FROM (title,body,summary,settings), first_published, settings
            FROM catalog.materials ORDER BY slug`)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[material])
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		httpcommon.WriteJSON(w, 200, items)
	}))
	save := protect(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			material
			Action string `json:"action"`
		}
		if !httpcommon.AdminJSONBody(w, r, &in, 128<<10) {
			return
		}
		if slug := r.PathValue("slug"); slug != "" {
			if in.Version <= 0 || (in.Slug != "" && in.Slug != slug) {
				httpcommon.Fail(w, 400, "invalid", "Проверьте адрес и версию")
				return
			}
			in.Slug = slug
		}
		session := r.Context().Value(materialActorKey{}).(httpcommon.Session)
		if session.Role != "admin" && (in.Action != "draft" || in.Slug == "about" || in.Slug == "contacts") {
			httpcommon.Forbidden(w)
			return
		}
		if !materialSlug.MatchString(in.Slug) || len(in.Slug) > 100 || strings.TrimSpace(in.Title) == "" || len(in.Title) > 500 || len(in.Summary) > 1600 || (in.Action != "draft" && in.Action != "publish" && in.Action != "withdraw") {
			httpcommon.Fail(w, 400, "invalid", "Проверьте адрес, заголовок и действие")
			return
		}
		if err := catalogdata.ValidateHTML(in.Body); err != nil {
			httpcommon.Fail(w, 400, "invalid", err.Error())
			return
		}
		if err := validateMaterialSettings(in.Slug, in.Settings); err != nil {
			httpcommon.Fail(w, 400, "invalid", err.Error())
			return
		}
		var settings any
		if len(in.Settings) != 0 {
			settings = in.Settings
		}
		actor := session.Username
		args := []any{in.Slug, in.Title, in.Body, in.Action, in.Summary, settings, actor}
		const publication = "jsonb_build_object('slug',$1::text,'title',$2::text,'body',$3::text,'summary',$5::text)"
		query := `INSERT INTO catalog.materials(slug,title,body,summary,settings,published,first_published)
 VALUES ($1,$2,$3,$5,$6,CASE WHEN $4='publish' THEN ` + publication + ` ||
 CASE WHEN $6::jsonb IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('settings',$6::jsonb) END END,
 CASE WHEN $4='publish' THEN now() END) ON CONFLICT DO NOTHING`
		if in.Version != 0 {
			args = append(args, in.Version)
			query = `UPDATE catalog.materials SET title=$2,body=$3,summary=$5,settings=coalesce($6::jsonb,settings),version=version+1,
 published=CASE $4 WHEN 'publish' THEN ` + publication + ` ||
 CASE WHEN coalesce($6::jsonb,settings) IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('settings',coalesce($6::jsonb,settings)) END
 WHEN 'withdraw' THEN NULL ELSE published END,
 first_published=CASE WHEN $4='publish' THEN coalesce(first_published,now()) ELSE first_published END
 WHERE slug=$1 AND version=$8`
		}
		// The optimistic write and its revision commit in the same statement.
		query = "WITH saved AS (" + query + ` RETURNING slug,version,title,summary,body,settings)
 INSERT INTO catalog.material_history(slug,version,actor,created_at,action,title,summary,body,settings)
 SELECT slug,version,$7,now(),$4,title,summary,body,settings FROM saved RETURNING version`
		var version int64
		err := pool.QueryRow(r.Context(), query, args...).Scan(&version)
		if errors.Is(err, pgx.ErrNoRows) {
			httpcommon.Fail(w, 409, "conflict", "Материал изменён или адрес занят")
			return
		}
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		if in.Action != "draft" {
			storefront.RequestPublication(r.Context())
		}
		httpcommon.WriteJSON(w, 200, map[string]int64{"version": version})
	})
	mux.HandleFunc("POST /api/admin/materials", save)
	mux.HandleFunc("PUT /api/admin/materials/{slug}", save)
	mux.HandleFunc("GET /api/admin/materials/{slug}/history", protect(func(w http.ResponseWriter, r *http.Request) {
		rows, err := pool.Query(r.Context(), `SELECT version,actor,created_at,action,summary,title,body,settings
 FROM catalog.material_history WHERE slug=$1 ORDER BY version DESC`, r.PathValue("slug"))
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		revisions, err := pgx.CollectRows(rows, pgx.RowToStructByPos[materialRevision])
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		if len(revisions) == 0 {
			httpcommon.Fail(w, 404, "not_found", "Материал не найден")
			return
		}
		httpcommon.WriteJSON(w, 200, revisions)
	}))
}

func validateMaterialSettings(slug string, settings jsontext.Value) error {
	if len(settings) == 0 {
		return nil
	}
	var fields map[string]jsontext.Value
	if settings.Kind() != '{' || json.Unmarshal(settings, &fields) != nil {
		return errors.New("Настройки должны быть объектом")
	}
	switch slug {
	case "about":
		var tags []jsontext.Value
		raw := fields["tags"]
		if len(fields) != 1 || raw.Kind() != '[' || json.Unmarshal(raw, &tags) != nil || len(tags) > 32 {
			return errors.New("Укажите до 32 тегов")
		}
		for _, raw := range tags {
			var tag string
			if raw.Kind() != '"' || json.Unmarshal(raw, &tag) != nil || strings.TrimSpace(tag) == "" || len(tag) > 240 {
				return errors.New("Тег должен содержать от 1 до 240 байт текста")
			}
		}
	case "contacts":
		for key, raw := range fields {
			var value string
			if raw.Kind() != '"' || json.Unmarshal(raw, &value) != nil || len(value) > 2048 {
				return errors.New("Поля контактов должны быть строками до 2048 байт")
			}
			switch key {
			case "address", "phone", "hours":
			case "max_url", "telegram_url", "whatsapp_url":
				if value != "" && !safeMaterialURL(value) {
					return errors.New("Укажите абсолютную HTTPS-ссылку без учётных данных")
				}
			default:
				return errors.New("Неизвестное поле контактов")
			}
		}
	default:
		return errors.New("Настройки доступны для страниц «О нас» и «Контакты»")
	}
	return nil
}

func safeMaterialURL(value string) bool {
	if strings.ContainsRune(value, '\\') || strings.ContainsFunc(value, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}) {
		return false
	}
	u, err := url.Parse(value)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil
}
