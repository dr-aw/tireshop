variable "datasource_uid" {
  description = "UID of the read-only Google Cloud Monitoring connection in Grafana."
  type        = string
  validation {
    condition     = can(regex("^[a-zA-Z0-9_-]{1,40}$", var.datasource_uid))
    error_message = "Use the UID from the data source URL, not a name, token or URL."
  }
}

locals {
  datasource  = { type = "stackdriver", uid = var.datasource_uid }
  services_re = join("|", local.services)
  errors_query = join("\n", [
    "resource.type=\"cloud_run_revision\"",
    "resource.labels.location=\"${local.location}\"",
    "resource.labels.service_name=~\"^(${local.services_re})$\"",
    "httpRequest.status>=500",
  ])
  errors_url = "https://console.cloud.google.com/logs/query;query=${urlencode(local.errors_query)}?project=${local.project}"
  login_url  = "https://console.cloud.google.com/logs/query;query=${urlencode("${local.log_scope}\njsonPayload.msg=~\"^admin_login_\"")}?project=${local.project}"

  # Native Monitoring queries preserve sparse DELTA samples, including a single refusal.
  base_filters = [
    "resource.type", "=", "cloud_run_revision", "AND",
    "resource.label.project_id", "=", local.project, "AND",
    "resource.label.location", "=", local.location, "AND",
  ]
  charts = [
    {
      title       = "Запросы в секунду", unit = "reqps", metric = "request_count",
      aligner     = "ALIGN_RATE", reducer = "REDUCE_SUM", filters = []
      description = "Средняя частота за минуту. Только запросы, дошедшие до контейнеров."
    },
    {
      title       = "Время ответа · p95", unit = "ms", metric = "request_latencies",
      aligner     = "ALIGN_SUM", reducer = "REDUCE_PERCENTILE_95", filters = []
      description = "95% запросов обрабатываются быстрее этой границы. Время внутри Cloud Run без запуска контейнера и пути до клиента."
    },
    {
      title       = "Ошибки 5xx за минуту", unit = "short", metric = "request_count",
      aligner     = "ALIGN_SUM", reducer = "REDUCE_SUM", filters = ["AND", "metric.label.response_code_class", "=", "5xx"]
      description = "Письмо при пяти ошибках одного API за пять минут. Для диагностики откройте журнал 5xx."
    },
    {
      title       = "Ответы 429 за минуту", unit = "short", metric = "request_count",
      aligner     = "ALIGN_SUM", reducer = "REDUCE_SUM", filters = ["AND", "metric.label.response_code", "=", "429"]
      description = "Ограничения всех маршрутов внутри API. Отказы до попадания в контейнер не учитываются."
    },
    {
      title       = "Экземпляры Cloud Run", unit = "short", metric = "container/instance_count",
      aligner     = "ALIGN_MEAN", reducer = "REDUCE_SUM", filters = []
      description = "Сумма экземпляров по версиям и состояниям. При масштабировании до нуля ряд может исчезнуть."
    },
  ]

  panels = [for i, chart in local.charts : {
    id         = i + 1, type = "timeseries", title = chart.title, description = chart.description
    datasource = local.datasource
    gridPos    = { x = i % 2 * 12, y = floor(i / 2) * 9, h = 9, w = 12 }
    targets = [{
      refId   = "A", datasource = local.datasource, queryType = "timeSeriesList"
      aliasBy = "{{resource.label.service_name}}"
      timeSeriesList = {
        projectName = local.project
        filters = concat(local.base_filters, [
          "resource.label.service_name", "=~", local.services_re, "AND",
          "metric.type", "=", "run.googleapis.com/${chart.metric}"
        ], chart.filters)
        perSeriesAligner = chart.aligner, crossSeriesReducer = chart.reducer
        alignmentPeriod  = "60s", groupBys = ["resource.label.service_name"]
      }
    }]
    fieldConfig = {
      defaults = {
        unit   = chart.unit, min = 0
        custom = { fillOpacity = 12, lineWidth = 2, showPoints = "auto", lineInterpolation = i == 4 ? "stepAfter" : "linear", spanNulls = false }
      }
      overrides = [for index, name in local.services : {
        matcher    = { id = "byName", options = name }
        properties = [{ id = "color", value = { mode = "fixed", fixedColor = ["blue", "green", "purple"][index] } }]
      }]
    }
    options = local.chart_options
  }]
  chart_options = {
    legend  = { displayMode = "list", placement = "bottom", showLegend = true, calcs = ["max"] }
    tooltip = { mode = "multi", sort = "desc" }
  }
  login_panel = {
    id          = 6, type = "timeseries", title = "Входы в админку за минуту"
    description = "По всем версиям requests. Пороги за 10 минут — 10 отказов или 20 ограничений. Пропуск данных может означать отсутствие событий или задержку доставки логов."
    gridPos     = { x = 12, y = 18, h = 9, w = 12 }
    datasource  = local.datasource
    targets = [for key, event in local.login_events : {
      refId     = upper(substr(key, 0, 1)), datasource = local.datasource
      queryType = "timeSeriesList", aliasBy = event
      timeSeriesList = {
        projectName = local.project
        filters = concat(local.base_filters, [
          "resource.label.service_name", "=", "tireshop-requests", "AND",
          "metric.type", "=", "logging.googleapis.com/user/${google_logging_metric.login[key].name}"
        ])
        alignmentPeriod = "60s", perSeriesAligner = "ALIGN_SUM", crossSeriesReducer = "REDUCE_SUM", groupBys = []
      }
    }]
    options = local.chart_options
    fieldConfig = {
      defaults = { min = 0, decimals = 0, custom = { drawStyle = "bars", fillOpacity = 75, stacking = { mode = "normal", group = "A" } } }
      overrides = [for key, color in { failed = "red", limited = "orange", success = "green" } : {
        matcher    = { id = "byName", options = local.login_events[key] }
        properties = [{ id = "color", value = { mode = "fixed", fixedColor = color } }]
      }]
    }
  }
}

resource "grafana_dashboard" "shop" {
  config_json = jsonencode({
    uid           = "tireshop-cloud-run", title = "Tireshop · работа сервисов", tags = ["tireshop", "production"]
    schemaVersion = 39, timezone = "Asia/Irkutsk", refresh = "1m"
    time          = { from = "now-6h", to = "now" }
    timepicker    = { refresh_intervals = ["1m", "5m", "15m", "30m", "1h"] }
    links = [for name, link in {
      "Журнал входов" = local.login_url
      "Ошибки 5xx"    = local.errors_url
      "Инциденты"     = "https://console.cloud.google.com/monitoring/alerting?project=${local.project}"
    } : { type = "link", title = name, url = link, targetBlank = true }]
    panels = concat(local.panels, [local.login_panel])
  })
}

output "dashboard_url" {
  value = grafana_dashboard.shop.url
}
