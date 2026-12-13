variable "alert_email" {
  description = "Private recipient of incident and recovery notifications."
  type        = string
  sensitive   = true
  validation {
    condition     = can(regex("^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$", var.alert_email))
    error_message = "Set one valid monitoring email address."
  }
}

locals {
  login_events = {
    failed  = "Неверные данные входа"
    limited = "Попытки входа, отклонённые ограничителем"
    success = "Успешные входы"
  }
  log_scope = join("\n", [
    "resource.type=\"cloud_run_revision\"",
    "resource.labels.project_id=\"${local.project}\"",
    "resource.labels.location=\"${local.location}\"",
    "resource.labels.service_name=\"tireshop-requests\"",
    "logName=\"projects/${local.project}/logs/run.googleapis.com%2Fstdout\"",
  ])
  run_scope = join(" AND ", [
    "resource.type = \"cloud_run_revision\"",
    "resource.labels.project_id = \"${local.project}\"",
    "resource.labels.location = \"${local.location}\"",
  ])
  alerts = {
    failed = {
      title   = "10 отказов входа за 10 минут"
      details = "Проверьте admin_login_failed и соседние успешные входы. Считаются все пользователи вместе. [Журнал входов](${local.login_url})"
      count   = 10
      window  = "600s"
      filter  = "metric.type = \"logging.googleapis.com/user/${google_logging_metric.login["failed"].name}\" AND resource.labels.service_name = \"tireshop-requests\""
    }
    limited = {
      title   = "20 ограничений входа за 10 минут"
      details = "Проверьте admin_login_limited, нагрузку requests и общий IP шлюза. Ограничения не входят в число неверных паролей. [Журнал входов](${local.login_url})"
      count   = 20
      window  = "600s"
      filter  = "metric.type = \"logging.googleapis.com/user/${google_logging_metric.login["limited"].name}\" AND resource.labels.service_name = \"tireshop-requests\""
    }
    server = {
      title   = "5 ответов 5xx за 5 минут на одном API"
      details = "Проверьте сервис из инцидента, последние релизы, ошибки Cloud Run и доступность БД. [Журнал ошибок](${local.errors_url})"
      count   = 5
      window  = "300s"
      filter  = "metric.type = \"run.googleapis.com/request_count\" AND metric.labels.response_code_class = \"5xx\" AND resource.labels.service_name = one_of(${join(", ", [for service in local.services : jsonencode(service)])})"
    }
  }
}

resource "google_logging_metric" "login" {
  for_each    = local.login_events
  name        = "tireshop_admin_login_${each.key}"
  description = each.value
  filter      = "${local.log_scope}\njsonPayload.msg=\"admin_login_${each.key}\""
  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_monitoring_notification_channel" "email" {
  display_name = "Tireshop · дежурная почта"
  type         = "email"
  labels       = { email_address = var.alert_email }
  force_delete = false
}

resource "google_monitoring_alert_policy" "shop" {
  for_each              = local.alerts
  display_name          = "Tireshop · ${each.value.title}"
  combiner              = "OR"
  enabled               = true
  notification_channels = [google_monitoring_notification_channel.email.name]

  documentation {
    mime_type = "text/markdown"
    content   = each.value.details
  }

  conditions {
    display_name = each.value.title
    condition_threshold {
      filter = "${local.run_scope} AND ${each.value.filter}"
      # Strict comparison on integer event counts includes the Nth event.
      comparison      = "COMPARISON_GT"
      threshold_value = each.value.count - 1
      duration        = "0s"
      aggregations {
        alignment_period     = each.value.window
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = ["resource.label.service_name"]
      }
      trigger { count = 1 }
    }
  }

  alert_strategy {
    auto_close           = "1800s"
    notification_prompts = ["OPENED", "CLOSED"]
  }
}
