mock_provider "google" {}
mock_provider "grafana" {}

variables {
  alert_email    = "ops@example.invalid"
  datasource_uid = "monitoring-test"
}

run "production_contract" {
  command = plan
  assert {
    condition = length(google_logging_metric.login) == 3 && alltrue([
      for key, metric in google_logging_metric.login :
      metric.name == "tireshop_admin_login_${key}" &&
      strcontains(metric.filter, "jsonPayload.msg=\"admin_login_${key}\"") &&
      strcontains(metric.filter, "resource.labels.service_name=\"tireshop-requests\"") &&
      strcontains(metric.filter, "run.googleapis.com%2Fstdout") &&
      metric.metric_descriptor[0].metric_kind == "DELTA" &&
      length(metric.metric_descriptor[0].labels) == 0 &&
      strcontains(file("${path.module}/../../internal/requestsapi/admin_auth.go"), "\"admin_login_${key}\"")
    ])
    error_message = "Count the three exact structured login events from requests stdout without personal labels."
  }
  assert {
    condition = google_monitoring_notification_channel.email.type == "email" && alltrue([
      for key, policy in google_monitoring_alert_policy.shop :
      policy.enabled &&
      policy.conditions[0].condition_threshold[0].duration == "0s" &&
      policy.conditions[0].condition_threshold[0].comparison == "COMPARISON_GT" &&
      policy.conditions[0].condition_threshold[0].threshold_value == { failed = 9, limited = 19, server = 4 }[key] &&
      policy.conditions[0].condition_threshold[0].aggregations[0].alignment_period == (key == "server" ? "300s" : "600s") &&
      policy.conditions[0].condition_threshold[0].aggregations[0].per_series_aligner == "ALIGN_SUM" &&
      policy.conditions[0].condition_threshold[0].aggregations[0].cross_series_reducer == "REDUCE_SUM" &&
      one(policy.conditions[0].condition_threshold[0].aggregations[0].group_by_fields) == "resource.label.service_name" &&
      strcontains(policy.conditions[0].condition_threshold[0].filter, key == "server" ? "response_code_class = \"5xx\"" : "user/tireshop_admin_login_${key}\"")
    ])
    error_message = "Aggregate all revisions per API, trigger on event 10, 20 or 5 with no retest delay."
  }
  assert {
    condition = (
      length(google_monitoring_alert_policy.shop) == 3 &&
      length(local.services) == 3 &&
      alltrue([for service in split("\n", trimspace(file("${path.module}/../../.github/api-services.txt"))) :
        strcontains(local.alerts.server.filter, "\"tireshop-${service}\"") &&
        contains(local.services, "tireshop-${service}")
      ])
    )
    error_message = "An API is missing from the 5xx policy or the dashboard."
  }
  assert {
    condition = (
      length(jsondecode(grafana_dashboard.shop.config_json).panels) == 6 &&
      length(local.login_panel.targets) == 3 &&
      local.panels[1].targets[0].timeSeriesList.crossSeriesReducer == "REDUCE_PERCENTILE_95" &&
      alltrue(flatten([for panel in jsondecode(grafana_dashboard.shop.config_json).panels : [
        for q in panel.targets : q.datasource.uid == "monitoring-test" &&
        q.queryType == "timeSeriesList" && q.timeSeriesList.projectName == "tireshop-513806" &&
        contains(q.timeSeriesList.filters, "europe-west4") && contains(q.timeSeriesList.filters, "metric.type") &&
        length(q.timeSeriesList.filters) % 4 == 3
      ]]))
    )
    error_message = "Dashboard targets must be valid scoped Google Cloud Monitoring queries."
  }
}

run "email_required" {
  command = plan
  variables { alert_email = "" }
  expect_failures = [var.alert_email]
}

run "refuse_datasource_url" {
  command = plan
  variables { datasource_uid = "https://example.invalid/" }
  expect_failures = [var.datasource_uid]
}
