package catalogdata

import (
	"fmt"
	"io"
	"net/url"
	"strconv"
	"strings"

	"golang.org/x/net/html"
)

// ValidateHTML accepts plain text or the documented material HTML fragment.
func ValidateHTML(value string) error {
	if len(value) > 24000 {
		return fmt.Errorf("Материал превышает 24000 байт")
	}
	z := html.NewTokenizer(strings.NewReader(value))
	for {
		switch z.Next() {
		case html.ErrorToken:
			if z.Err() == io.EOF {
				return nil
			}
			return z.Err()
		case html.TextToken:
			continue
		case html.StartTagToken, html.EndTagToken, html.SelfClosingTagToken:
			t := z.Token()
			switch t.Data {
			case "p", "div", "br", "h2", "h3", "strong", "b", "em", "i", "u", "ul", "ol", "li", "blockquote", "center", "a", "img",
				"table", "thead", "tbody", "tfoot", "tr", "th", "td":
			default:
				return fmt.Errorf("Недопустимый тег <%s>", t.Data)
			}
			for _, a := range t.Attr {
				if (t.Data == "th" || t.Data == "td") && (a.Key == "colspan" || a.Key == "rowspan") {
					span, err := strconv.Atoi(a.Val)
					if err != nil || span < 1 || span > 100 || strconv.Itoa(span) != a.Val {
						return fmt.Errorf("Объединение ячеек должно быть от 1 до 100")
					}
					continue
				}
				if t.Data == "img" && a.Key == "alt" {
					continue
				}
				u, err := url.Parse(a.Val)
				local := strings.HasPrefix(a.Val, "/") && !strings.HasPrefix(a.Val, "//")
				if err == nil && !strings.ContainsAny(a.Val, " \\\n\t\r") {
					if t.Data == "a" && a.Key == "href" && (local || ((u.Scheme == "https" || u.Scheme == "http") && u.Host != "") || u.Scheme == "tel" || u.Scheme == "mailto") {
						continue
					}
					if t.Data == "img" && a.Key == "src" && strings.HasPrefix(strings.ToLower(a.Val), "https://") && u.Hostname() != "" && u.User == nil {
						continue
					}
					if t.Data == "img" && a.Key == "src" && !strings.Contains(u.Path, "..") && !strings.ContainsAny(u.Path, "\\?# \r\t\n") && u.RawQuery == "" && u.Fragment == "" && strings.HasPrefix(a.Val, "/media/") {
						continue
					}
				}
				return fmt.Errorf("Недопустимый атрибут или URL: %s", a.Key)
			}
		default:
			return fmt.Errorf("Ожидается фрагмент HTML")
		}
	}
}
