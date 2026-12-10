package exchangexlsx

import (
	"archive/zip"
	"bytes"
	"embed"
	"encoding/xml"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

//go:embed templates/*-v3.xlsx
var templates embed.FS

var (
	sampleRow  = regexp.MustCompile(`(?s)(<row r="([0-9]+)"[^>]*>)(.*?)</row>`)
	cellStyle  = regexp.MustCompile(`<c r="([A-P])[0-9]+" s="([0-9]+)"/>`)
	lastRow    = regexp.MustCompile(`(A1:[NO]|[FI]2:[FI])2"`)
	totalEnd   = regexp.MustCompile(`(:[AGHJ])2([),])`)
	xlsxEscape = regexp.MustCompile(`(?i)_x[0-9a-f]{4}_`)
)

// Export writes the supplied snapshot in slice order using the matching v3 template.
func Export(kind string, rows []Row) ([]byte, error) {
	p, ok := profiles[kind]
	if !ok {
		return nil, fmt.Errorf("unknown workbook kind %q", kind)
	}
	if len(rows) >= 1048576 {
		return nil, fmt.Errorf("too many rows for XLSX")
	}
	template, err := templates.ReadFile("templates/" + kind + "-v3.xlsx")
	if err != nil {
		return nil, err
	}
	source, err := zip.NewReader(bytes.NewReader(template), int64(len(template)))
	if err != nil {
		return nil, err
	}

	var buf bytes.Buffer
	output := zip.NewWriter(&buf)
	end := strconv.Itoa(max(2, len(rows)+1))
	for _, part := range source.File {
		switch part.Name {
		case "xl/worksheets/sheet1.xml", "xl/worksheets/sheet3.xml", "xl/workbook.xml":
			reader, err := part.Open()
			if err != nil {
				return nil, err
			}
			data, err := io.ReadAll(reader)
			reader.Close()
			if err != nil {
				return nil, err
			}
			content := string(data)
			switch part.Name {
			case "xl/worksheets/sheet1.xml":
				content, err = productSheet(content, kind, p, rows, end)
				if err != nil {
					return nil, err
				}
			case "xl/worksheets/sheet3.xml":
				content = totalEnd.ReplaceAllString(content, "${1}"+end+"${2}")
			case "xl/workbook.xml":
				content = strings.ReplaceAll(content, "$N$2</definedName>", "$N$"+end+"</definedName>")
			}
			destination, err := output.Create(part.Name)
			if err != nil {
				return nil, err
			}
			if _, err := io.WriteString(destination, content); err != nil {
				return nil, err
			}
		default:
			if err := output.Copy(part); err != nil {
				return nil, err
			}
		}
	}
	if err := output.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func productSheet(content, kind string, p profile, rows []Row, end string) (string, error) {
	samples := sampleRow.FindAllStringSubmatch(content, -1)
	if len(samples) < 2 {
		return "", fmt.Errorf("missing style rows in %s template", kind)
	}
	// Row 1 is the header. Reuse the original position's height and cell styles.
	// Rows beyond the template inherit the first regular product row.
	var data strings.Builder
	for position, row := range rows {
		number := position + 2
		suffix := strconv.Itoa(number)
		sample := samples[1]
		if position+1 < len(samples) {
			sample = samples[position+1]
		}
		data.WriteString(strings.Replace(sample[1], `r="`+sample[2]+`"`, `r="`+suffix+`"`, 1))
		styles := make(map[byte]string)
		for _, cell := range cellStyle.FindAllStringSubmatch(sample[3], -1) {
			styles[cell[1][0]] = ` s="` + cell[2] + `"`
		}
		for index, header := range p.headers {
			column := byte('A' + index)
			ref := string(column) + suffix
			value := row.Values[header]
			fmt.Fprintf(&data, `<c r="%s"%s`, ref, styles[column])
			switch {
			case value == "":
				data.WriteString("/>")
			case p.isNumeric(index):
				normalized, ok := decimal(value)
				if !ok {
					return "", fmt.Errorf("%s: invalid numeric value for %q", ref, header)
				}
				fmt.Fprintf(&data, "><v>%s</v></c>", normalized)
			default:
				if !validText(value) {
					return "", fmt.Errorf("%s: invalid XLSX cell text", ref)
				}
				if formula := exportFormula(kind, ref, rows, number, value); formula != "" {
					data.WriteString(` t="str"><f>`)
					xml.EscapeText(&data, []byte(formula))
					data.WriteString("</f><v>")
					writeText(&data, value)
					data.WriteString("</v></c>")
				} else {
					data.WriteString(` t="inlineStr"><is><t xml:space="preserve">`)
					writeText(&data, value)
					data.WriteString("</t></is></c>")
				}
			}
		}
		if style := styles['O']; style != "" {
			fmt.Fprintf(&data, `<c r="O%s"%s/>`, suffix, style)
		}
		data.WriteString("</row>")
	}
	before, _, _ := strings.Cut(content, samples[1][0])
	_, after, _ := strings.Cut(content, samples[len(samples)-1][0])
	content = before + data.String() + after
	return lastRow.ReplaceAllString(content, "${1}"+end+`"`), nil
}

func writeText(dst *strings.Builder, value string) {
	value = xlsxEscape.ReplaceAllStringFunc(value, func(s string) string { return "_x005F_" + s[1:] })
	xml.EscapeText(dst, []byte(value))
}

func validText(value string) bool {
	if !utf8.ValidString(value) {
		return false
	}
	units := 0
	for _, character := range value {
		if character < ' ' && character != '\t' && character != '\n' && character != '\r' ||
			character == 0xfffe || character == 0xffff {
			return false
		}
		units++
		if character > 0xffff {
			units++
		}
	}
	return units <= 32767
}

func exportFormula(kind, ref string, rows []Row, number int, value string) string {
	if kind != "wheel" {
		return ""
	}
	switch ref {
	case "I9":
		if rows[4].Values["Сверловка"] == value {
			return "I6"
		}
	case "J9":
		if rows[5].Values["Тип"] == value {
			return "J7"
		}
	}
	if ref[0] != 'A' {
		return ""
	}
	fields := rows[number-2].Values
	diameter, valid := decimal(fields["Диаметр"])
	if !valid || strings.HasPrefix(diameter, "-") {
		return ""
	}
	whole, _, _ := strings.Cut(diameter, ".")
	prefix := "A"
	if strings.EqualFold(fields["Тип"], "Штампованный") {
		prefix = "S"
	}
	condition := "N"
	if strings.EqualFold(fields["Состояние"], "б/у") {
		condition = "U"
	}
	if value == fmt.Sprintf("%s%s-%s%02d", prefix, condition, whole, number-1) {
		return wheelFormula(number)
	}
	return ""
}
