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

variable "image" {
  type = string
  validation {
    condition     = can(regex("^europe-west4-docker\\.pkg\\.dev/tireshop-513806/migrations/migrator@sha256:[a-f0-9]{64}$", var.image))
    error_message = "Use an approved immutable image from the operator's repository."
  }
}

variable "bundle" {
  type = string
  validation {
    condition     = can(regex("^[a-f0-9]{64}$", var.bundle))
    error_message = "Supply the SHA-256 printed by bundle.sh."
  }
}

variable "versions" {
  type = object({ password = string, ca = string })
  validation {
    condition     = alltrue([for v in values(var.versions) : can(regex("^[1-9][0-9]*$", v))])
    error_message = "Pin both Secret Manager versions."
  }
}

locals {
  secrets = { password = "tireshop-migration-password", ca = "tireshop-ca" }
}

resource "google_service_account" "migrator" {
  account_id = "tireshop-migrator"
}

resource "google_secret_manager_secret_iam_member" "read" {
  for_each  = local.secrets
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.migrator.email}"
}

resource "google_cloud_run_v2_job" "migrate" {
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
        image = var.image
        resources {
          limits = { cpu = "1", memory = "512Mi" }
        }
        env {
          name  = "MIGRATION_BUNDLE"
          value = var.bundle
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
  for_each = toset(["roles/run.invoker", "roles/run.viewer"])
  project  = google_cloud_run_v2_job.migrate.project
  location = google_cloud_run_v2_job.migrate.location
  name     = google_cloud_run_v2_job.migrate.name
  member   = "serviceAccount:tireshop-deploy@tireshop-513806.iam.gserviceaccount.com"
  role     = each.key
}
