variable "stage" {
  type     = string
  default  = "prepare"
  nullable = false
  validation {
    condition     = contains(["prepare", "registry", "trial", "schedule", "pause"], var.stage)
    error_message = "Choose prepare, registry, trial, schedule or pause."
  }
}

variable "backup_alert_email" {
  description = "Owner's email for backup incidents only."
  type        = string
  default     = null
  sensitive   = true
  validation {
    condition = !contains(["schedule", "pause"], var.stage) || (
      can(regex("^[^@,;<>[:space:]]+@[^@,;<>[:space:]]+\\.[^@,;<>[:space:]]+$", var.backup_alert_email))
    )
    error_message = "Supply one email address for backup alerts."
  }
}

variable "job" {
  type = object({
    image     = string
    recipient = string
    password  = string
    ca        = string
  })
  default = null
  validation {
    condition = contains(["prepare", "registry"], var.stage) ? var.job == null : (
      can(regex("^europe-west4-docker[.]pkg[.]dev/tireshop-513806/backups/backup@sha256:[0-9a-f]{64}$", var.job.image)) &&
      (can(regex("^age1[0-9a-z]{58}$", var.job.recipient)) ||
      (can(regex("^age1pq1[0-9a-z]+$", var.job.recipient)) && try(length(var.job.recipient), 0) == 1959)) &&
      can(regex("^[1-9][0-9]*$", var.job.password)) && can(regex("^[1-9][0-9]*$", var.job.ca))
    )
    error_message = "Pin the backup image digest, public age recipient and two numeric secret versions."
  }
}

locals {
  active    = var.job != null
  scheduler = contains(["schedule", "pause"], var.stage)
  secrets   = { password = google_secret_manager_secret.password.secret_id, ca = "tireshop-ca" }
}

resource "google_artifact_registry_repository" "backup" {
  count         = var.stage == "prepare" ? 0 : 1
  location      = local.region
  repository_id = "backups"
  format        = "DOCKER"
  lifecycle { prevent_destroy = true }
}

resource "google_service_account" "worker" {
  count      = local.active ? 1 : 0
  account_id = "tireshop-backup"
}

resource "google_secret_manager_secret_iam_member" "read" {
  for_each  = local.active ? local.secrets : {}
  secret_id = each.value
  member    = "serviceAccount:${google_service_account.worker[0].email}"
  role      = "roles/secretmanager.secretAccessor"
}

resource "google_storage_bucket_iam_member" "write" {
  count  = local.active ? 1 : 0
  bucket = google_storage_bucket.archives.name
  member = "serviceAccount:${google_service_account.worker[0].email}"
  role   = "roles/storage.objectCreator"
}

resource "google_cloud_run_v2_job" "backup" {
  count               = local.active ? 1 : 0
  name                = "tireshop-backup"
  location            = local.region
  deletion_protection = true
  lifecycle { prevent_destroy = true }
  template {
    task_count  = 1
    parallelism = 1
    template {
      service_account = google_service_account.worker[0].email
      timeout         = "600s"
      max_retries     = 0
      containers {
        image = var.job.image
        resources {
          limits = { cpu = "1", memory = "2Gi" }
        }
        env {
          name  = "AGE_RECIPIENT"
          value = var.job.recipient
        }
        dynamic "volume_mounts" {
          for_each = local.secrets
          content {
            name       = volume_mounts.key
            mount_path = "/etc/${volume_mounts.key}"
          }
        }
      }
      dynamic "volumes" {
        for_each = local.secrets
        content {
          name = volumes.key
          secret {
            secret = volumes.value
            items {
              version = var.job[volumes.key]
              path    = "value"
            }
          }
        }
      }
    }
  }
  depends_on = [google_secret_manager_secret_iam_member.read, google_storage_bucket_iam_member.write]
}

# The scheduler can invoke this job only. It has no storage or secret bindings.
resource "google_project_service" "scheduler" {
  count              = local.scheduler ? 1 : 0
  service            = "cloudscheduler.googleapis.com"
  disable_on_destroy = false
}

resource "google_service_account" "scheduler" {
  count      = local.scheduler ? 1 : 0
  account_id = "tireshop-backup-scheduler"
}

resource "google_cloud_run_v2_job_iam_member" "invoke" {
  count    = local.scheduler ? 1 : 0
  location = local.region
  name     = google_cloud_run_v2_job.backup[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.scheduler[0].email}"
}

resource "google_cloud_scheduler_job" "backup" {
  count     = local.scheduler ? 1 : 0
  name      = "tireshop-backup"
  region    = local.region
  schedule  = "0 6,14,22 * * *"
  time_zone = "Asia/Irkutsk"
  paused    = var.stage == "pause"
  retry_config { retry_count = 0 }
  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${local.project}/locations/${local.region}/jobs/${google_cloud_run_v2_job.backup[0].name}:run"
    oauth_token {
      service_account_email = google_service_account.scheduler[0].email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }
  lifecycle { prevent_destroy = true }
  depends_on = [google_project_service.scheduler, google_cloud_run_v2_job_iam_member.invoke, google_monitoring_alert_policy.stale]
}

# Emit the signal only after Cloud Storage has acknowledged the whole object.
resource "google_logging_metric" "uploaded" {
  count  = local.active ? 1 : 0
  name   = "tireshop_backup_uploaded"
  filter = <<-FILTER
    resource.type="cloud_run_job"
    resource.labels.location="${local.region}"
    resource.labels.job_name="${google_cloud_run_v2_job.backup[0].name}"
    logName="projects/${local.project}/logs/run.googleapis.com%2Fstdout"
    textPayload="tireshop_backup_uploaded"
  FILTER
}

resource "google_monitoring_notification_channel" "backup" {
  count        = local.scheduler ? 1 : 0
  display_name = "Tireshop · резервные копии Aiven"
  type         = "email"
  labels       = { email_address = var.backup_alert_email }
  force_delete = false
}

resource "google_monitoring_alert_policy" "stale" {
  count                 = local.scheduler ? 1 : 0
  display_name          = "Tireshop · ошибка резервного копирования Aiven"
  combiner              = "OR"
  enabled               = var.stage == "schedule"
  notification_channels = [google_monitoring_notification_channel.backup[0].name]
  alert_strategy {
    notification_prompts = ["OPENED"]
  }
  documentation {
    mime_type = "text/markdown"
    content   = "Проверьте последние запуски tireshop-backup в Cloud Run, расписание Cloud Scheduler и дату последнего объекта в GCS. После устранения причины проверьте выгрузку командой `bash deploy/backup/production.sh run` на Mac."
  }
  conditions {
    display_name = "Запуск завершился ошибкой или за 10 часов нет подтверждения загрузки в GCS"
    condition_prometheus_query_language {
      # The failure window bridges the two hours from a missed eight-hour run
      # to the freshness deadline. Both sides emit one unlabelled time series.
      query               = <<-PROMQL
        (sum(increase({"run.googleapis.com/job/completed_execution_count", monitored_resource="cloud_run_job", project_id="${local.project}", location="${local.region}", job_name="${google_cloud_run_v2_job.backup[0].name}", result=~"(?i)fail(ed|ure)?"}[3h])) > 0)
        or
        ((sum(increase({"logging.googleapis.com/user/${google_logging_metric.uploaded[0].name}", monitored_resource="cloud_run_job", project_id="${local.project}"}[10h])) or vector(0)) <= 0)
      PROMQL
      duration            = "300s"
      evaluation_interval = "60s"
    }
  }
}

output "stage" { value = var.stage }

# Reuse the configured address on pause, resume and image upgrades.
output "backup_alert_email" {
  value     = local.scheduler ? var.backup_alert_email : null
  sensitive = true
}

# Contains only the public recipient, image digest and version numbers.
output "job" { value = var.job }
