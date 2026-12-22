mock_provider "google" {}
variables {
  stage = "trial"
  job = {
    image     = "europe-west4-docker.pkg.dev/tireshop-513806/backups/backup@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    recipient = "age1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    password  = "2"
    ca        = "1"
  }
}
run "only_registry_before_image" {
  command = plan
  variables {
    stage = "registry"
    job   = null
  }
  assert {
    condition = (
      length(google_artifact_registry_repository.backup) == 1 &&
      length(google_cloud_run_v2_job.backup) == 0 && length(google_service_account.worker) == 0 &&
      length(google_secret_manager_secret_iam_member.read) == 0 && length(google_storage_bucket_iam_member.write) == 0
    )
    error_message = "Do not grant runtime privileges before an image has been selected."
  }
}

run "one_task_create_only" {
  command = plan
  assert {
    condition = (
      google_cloud_run_v2_job.backup[0].template[0].task_count == 1 &&
      google_cloud_run_v2_job.backup[0].template[0].parallelism == 1 &&
      google_cloud_run_v2_job.backup[0].template[0].template[0].max_retries == 0 &&
      google_cloud_run_v2_job.backup[0].template[0].template[0].timeout == "600s" &&
      google_cloud_run_v2_job.backup[0].template[0].template[0].containers[0].image == var.job.image &&
      one(google_cloud_run_v2_job.backup[0].template[0].template[0].containers[0].env).value == var.job.recipient &&
      alltrue([for v in google_cloud_run_v2_job.backup[0].template[0].template[0].volumes : v.secret[0].items[0].version == var.job[v.name]])
    )
    error_message = "One bounded task with immutable inputs is required."
  }
  assert {
    condition = (
      google_storage_bucket_iam_member.write[0].role == "roles/storage.objectCreator" &&
      google_storage_bucket_iam_member.write[0].bucket == google_storage_bucket.archives.name &&
      toset([for m in google_secret_manager_secret_iam_member.read : m.secret_id]) == toset(["tireshop-ca", "tireshop-backup-password"]) &&
      alltrue([for m in google_secret_manager_secret_iam_member.read : m.role == "roles/secretmanager.secretAccessor"]) &&
      length(google_cloud_scheduler_job.backup) == 0 && length(google_cloud_run_v2_job_iam_member.invoke) == 0 &&
      length(google_monitoring_alert_policy.stale) == 0 && length(google_logging_metric.uploaded) == 1 &&
      length(google_monitoring_notification_channel.backup) == 0 && output.backup_alert_email == null
    )
    error_message = "Trial must not schedule, read archives, overwrite objects or use unrelated secrets."
  }
}
run "missing_alert_address" {
  command = plan
  variables { stage = "schedule" }
  expect_failures = [var.backup_alert_email]
}
run "invalid_alert_address" {
  command = plan
  variables {
    stage              = "schedule"
    backup_alert_email = "example.invalid"
  }
  expect_failures = [var.backup_alert_email]
}
run "automatic_irkt" {
  command = plan
  variables {
    stage              = "schedule"
    backup_alert_email = "backup+monitor@example.invalid"
  }
  override_resource {
    target          = google_monitoring_notification_channel.backup
    override_during = plan
    values          = { name = "projects/tireshop-513806/notificationChannels/123" }
  }
  assert {
    condition = (
      google_cloud_scheduler_job.backup[0].schedule == "0 6,14,22 * * *" &&
      google_cloud_scheduler_job.backup[0].time_zone == "Asia/Irkutsk" &&
      google_cloud_scheduler_job.backup[0].http_target[0].uri == "https://run.googleapis.com/v2/projects/tireshop-513806/locations/europe-west4/jobs/tireshop-backup:run" &&
      google_cloud_scheduler_job.backup[0].http_target[0].http_method == "POST" &&
      google_cloud_scheduler_job.backup[0].retry_config[0].retry_count == 0 &&
      !google_cloud_scheduler_job.backup[0].paused &&
      google_cloud_run_v2_job_iam_member.invoke[0].role == "roles/run.invoker" &&
      google_service_account.scheduler[0].account_id != google_service_account.worker[0].account_id &&
      google_monitoring_alert_policy.stale[0].enabled
    )
    error_message = "Only the dedicated scheduler should trigger three runs with alerting enabled."
  }
  assert {
    condition = (
      google_monitoring_notification_channel.backup[0].type == "email" &&
      google_monitoring_notification_channel.backup[0].labels["email_address"] == var.backup_alert_email &&
      issensitive(output.backup_alert_email) &&
      output.backup_alert_email == var.backup_alert_email &&
      one(google_monitoring_alert_policy.stale[0].notification_channels) == "projects/tireshop-513806/notificationChannels/123" &&
      one(google_monitoring_alert_policy.stale[0].alert_strategy[0].notification_prompts) == "OPENED" &&
      length(google_monitoring_alert_policy.stale[0].alert_strategy[0].notification_channel_strategy) == 0
    )
    error_message = "Use just the backup email channel and notify only when an incident opens."
  }
  assert {
    condition = (
      one(google_monitoring_alert_policy.stale[0].conditions).condition_prometheus_query_language[0].duration == "300s" &&
      alltrue([for fragment in [
        "job/completed_execution_count", "job_name=\"tireshop-backup\"", "result=~", "[3h])) > 0",
        "logging.googleapis.com/user/tireshop_backup_uploaded", "[10h])) or vector(0)) <= 0"
      ] : strcontains(google_monitoring_alert_policy.stale[0].conditions[0].condition_prometheus_query_language[0].query, fragment)])
    )
    error_message = "Use a single five-minute condition for failed executions and stale or missing upload data."
  }
}
run "pause_keeps_job" {
  command = plan
  variables {
    stage              = "pause"
    backup_alert_email = "backup+monitor@example.invalid"
  }
  assert {
    condition     = google_cloud_scheduler_job.backup[0].paused && !google_monitoring_alert_policy.stale[0].enabled && output.job == var.job && length(google_monitoring_notification_channel.backup) == 1
    error_message = "Pausing must retain the job and stop alerts."
  }
}
run "reject_latest" {
  command = plan
  variables {
    stage = "trial"
    job = {
      image     = "europe-west4-docker.pkg.dev/tireshop-513806/backups/backup:latest"
      recipient = "age1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      password  = "latest"
      ca        = "1"
    }
  }
  expect_failures = [var.job]
}
