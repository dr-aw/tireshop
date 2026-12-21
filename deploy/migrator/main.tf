# Applied by the operator only, with a dedicated bucket outside the deployer's IAM.
terraform {
  required_version = ">= 1.13, < 2.0"
  backend "gcs" {
    prefix = "tireshop/migrator"
  }
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "7.0.0"
    }
  }
}

provider "google" {
  project = "tireshop-513806"
  region  = "europe-west4"
}

variable "mode" {
  type     = string
  nullable = false
  validation {
    condition     = contains(["prepare", "check", "migrate", "release"], var.mode)
    error_message = "Choose prepare, check, migrate or release explicitly."
  }
}

variable "image" {
  type    = string
  default = null
  validation {
    condition     = var.image == null ? var.mode == "prepare" : can(regex("^europe-west4-docker\\.pkg\\.dev/tireshop-513806/migrations/migrator@sha256:[a-f0-9]{64}$", var.image))
    error_message = "Use an approved immutable image from the operator's repository."
  }
}

variable "bundle" {
  type    = string
  default = null
  validation {
    condition     = var.bundle == null ? var.mode == "prepare" : can(regex("^[a-f0-9]{64}$", var.bundle))
    error_message = "Supply the SHA-256 printed by bundle.sh."
  }
}

variable "versions" {
  type    = object({ password = string, ca = string })
  default = null
  validation {
    condition     = var.versions == null ? var.mode == "prepare" : alltrue([for v in values(var.versions) : can(regex("^[1-9][0-9]*$", v))])
    error_message = "Pin both Secret Manager versions."
  }
}

locals {
  secrets = { password = google_secret_manager_secret.password.secret_id, ca = "tireshop-ca" }
}

resource "google_artifact_registry_repository" "migrations" {
  location      = "europe-west4"
  repository_id = "migrations"
  format        = "DOCKER"
  lifecycle { prevent_destroy = true }
}

# Secret versions belong to the operator. The CA belongs to the API stack.
resource "google_secret_manager_secret" "password" {
  secret_id = "tireshop-migration-password"
  replication {
    auto {}
  }
  lifecycle { prevent_destroy = true }
}

resource "google_service_account" "migrator" {
  lifecycle { prevent_destroy = true }
  account_id = "tireshop-migrator"
}

resource "google_secret_manager_secret_iam_member" "read" {
  for_each  = var.mode == "prepare" ? {} : local.secrets
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.migrator.email}"
}

moved {
  from = google_cloud_run_v2_job.migrate
  to   = google_cloud_run_v2_job.migrate[0]
}

resource "google_cloud_run_v2_job" "migrate" {
  count = var.mode == "prepare" ? 0 : 1
  lifecycle { prevent_destroy = true }
  name                = "tireshop-migrator"
  location            = "europe-west4"
  deletion_protection = true
  template {
    task_count  = 1
    parallelism = 1
    template {
      service_account = google_service_account.migrator.email
      timeout         = "300s"
      max_retries     = 0
      containers {
        image = local.image
        # Override the write entrypoint even for an older image that lacks check.
        command = var.mode == "check" ? ["/bin/bash"] : []
        args    = var.mode == "check" ? ["-ec", "test \"$MIGRATION_BUNDLE\" = \"$(<bundle)\" && exec bash scripts/aiven-migrate.sh check"] : []
        resources {
          limits = { cpu = "1", memory = "512Mi" }
        }
        env {
          name  = "MIGRATION_BUNDLE"
          value = local.bundle
        }
        env {
          name  = "PGSSLROOTCERT"
          value = "/etc/ca/value"
        }
        env {
          name  = "MIGRATION_PASSWORD_FILE"
          value = "/etc/password/value"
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
              version = var.versions[volumes.key]
              path    = "value"
            }
          }
        }
      }
    }
  }
  depends_on = [google_secret_manager_secret_iam_member.read]
}

resource "google_cloud_run_v2_job_iam_member" "release" {
  for_each = var.mode == "release" ? toset(["roles/run.invoker", "roles/run.viewer"]) : toset([])
  project  = google_cloud_run_v2_job.migrate[0].project
  location = google_cloud_run_v2_job.migrate[0].location
  name     = google_cloud_run_v2_job.migrate[0].name
  member   = "serviceAccount:tireshop-deploy@tireshop-513806.iam.gserviceaccount.com"
  role     = each.key
}

# Promote the exact checked inputs. No secret values or generated credentials.
output "mode" {
  value = var.mode
}

output "inputs" {
  value = var.mode == "prepare" ? null : {
    image                  = local.image
    bundle                 = local.bundle
    versions               = var.versions
    cloud_build_repository = var.cloud_build_repository
    pause_builds           = var.pause_builds
  }
}
