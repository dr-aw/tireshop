# Only the eight resources owned by this stack may change.
([.resource_changes[].address] | sort) == ([
  "grafana_dashboard.shop",
  "google_logging_metric.login[\"failed\"]",
  "google_logging_metric.login[\"limited\"]",
  "google_logging_metric.login[\"success\"]",
  "google_monitoring_alert_policy.shop[\"failed\"]",
  "google_monitoring_alert_policy.shop[\"limited\"]",
  "google_monitoring_alert_policy.shop[\"server\"]",
  "google_monitoring_notification_channel.email"
] | sort) and
all(.resource_changes[];
  .change.actions == ["no-op"] or .change.actions == ["create"] or .change.actions == ["update"])
