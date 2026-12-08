terraform {
  required_version = ">= 1.13, < 2.0"
  backend "gcs" {
    prefix = "tireshop/production"
  }
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "7.0.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

variable "project_id" {
  type    = string
  default = "tireshop-513806"
}
variable "region" {
  type    = string
  default = "asia-southeast1"
}
variable "cloud_run_region" {
  description = "Cloud Run location. Defaults to region when unspecified."
  type        = string
  default     = null
}
variable "deploy_services" {
  type    = bool
  default = false
}
variable "public_without_invoker_iam" {
  description = "Public services with the Cloud Run Invoker IAM check disabled."
  type        = set(string)
  default     = []
  validation {
    condition     = alltrue([for name in var.public_without_invoker_iam : contains(["catalog", "requests"], name)])
    error_message = "Only catalog and requests are supported Cloud Run services."
  }
}
variable "requests_service_url" {
  description = "Public HTTPS requests service base URL for catalog session validation."
  type        = string
  default     = ""
  validation {
    condition     = var.requests_service_url == "" || can(regex("^https://[a-z0-9.-]+\\.run\\.app$", var.requests_service_url))
    error_message = "Use the HTTPS requests run.app URL without a trailing slash."
  }
}
variable "images" {
  description = "Artifact Registry image references pinned by sha256, keyed by catalog and requests."
  type        = map(string)
  default     = {}
  validation {
    condition = !var.deploy_services || (
      toset(keys(var.images)) == toset(["catalog", "requests"]) &&
      alltrue([for image in values(var.images) : can(regex("^[a-z0-9-]+-docker.pkg.dev/.+@sha256:[a-f0-9]{64}$", image))])
    )
    error_message = "Deployment requires catalog and requests Artifact Registry digests."
  }
}
variable "secret_versions" {
  type    = object({ catalog = string, requests = string, ca = string })
  default = { catalog = "1", requests = "1", ca = "1" }
}

locals {
  services = toset(["catalog", "requests"])
  apis     = toset(["run.googleapis.com", "artifactregistry.googleapis.com", "secretmanager.googleapis.com", "iam.googleapis.com"])
}

resource "google_project_service" "api" {
  for_each           = local.apis
  service            = each.value
  disable_on_destroy = false
}
resource "google_artifact_registry_repository" "api" {
  location      = var.region
  repository_id = "tireshop"
  format        = "DOCKER"
  depends_on    = [google_project_service.api]
  lifecycle { prevent_destroy = true }
}
resource "google_service_account" "api" {
  for_each     = local.services
  account_id   = "tireshop-${each.key}"
  display_name = "Tireshop ${each.key} runtime"
  depends_on   = [google_project_service.api]
}
resource "google_secret_manager_secret" "runtime" {
  for_each  = toset(["catalog", "requests", "ca"])
  secret_id = "tireshop-${each.key}"
  replication {
    auto {}
  }
  depends_on = [google_project_service.api]
  lifecycle { prevent_destroy = true }
}
# Values/versions are intentionally created by the operator outside Terraform.
resource "google_secret_manager_secret_iam_member" "password" {
  for_each  = local.services
  secret_id = google_secret_manager_secret.runtime[each.key].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api[each.key].email}"
}
resource "google_secret_manager_secret_iam_member" "ca" {
  for_each  = local.services
  secret_id = google_secret_manager_secret.runtime["ca"].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.api[each.key].email}"
}
resource "google_cloud_run_v2_service" "api" {
  for_each             = var.deploy_services ? local.services : toset([])
  name                 = "tireshop-${each.key}"
  location             = coalesce(var.cloud_run_region, var.region)
  deletion_protection  = true
  ingress              = "INGRESS_TRAFFIC_ALL"
  invoker_iam_disabled = contains(var.public_without_invoker_iam, each.key)
  scaling {
    min_instance_count = each.key == "catalog" && var.photo_uploads != null ? 1 : 0
    max_instance_count = 3
  }
  template {
    service_account                  = google_service_account.api[each.key].email
    max_instance_request_concurrency = 20
    timeout                          = "60s"
    scaling {
      min_instance_count = 0
      max_instance_count = 2
    }
    containers {
      name  = "${each.key}-1"
      image = var.images[each.key]
      ports { container_port = 10000 }
      resources {
        limits            = { cpu = "1", memory = each.key == "catalog" && var.photo_uploads != null ? "2Gi" : "512Mi" }
        cpu_idle          = each.key != "catalog" || var.photo_uploads == null
        startup_cpu_boost = true
      }
      dynamic "env" {
        for_each = merge({
          APP_ENV                            = "production"
          HTTP_ADDR                          = "0.0.0.0:10000"
          PGHOST                             = "pg-2f7b3aad-snorchello-5783.g.aivencloud.com"
          PGPORT                             = "22201"
          PGDATABASE                         = "defaultdb"
          PGUSER                             = "defaultdb_${each.key}_login"
          PGSSLROOTCERT                      = "/etc/tireshop-ca/ca.pem"
          PGPOOL_MAX_CONNS                   = "4"
          APP_ORIGINS                        = "https://d5d1rv6s94m1voi96dg6.y0g3kng5.apigw.yandexcloud.net,https://www.gruztyres38.ru,https://gruztyres38.ru"
          "${upper(each.key)}_PASSWORD_FILE" = "/etc/tireshop-password/password"
          }, each.key == "catalog" && var.requests_service_url != "" ? {
          ADMIN_SESSION_URL = "${var.requests_service_url}/api/admin/session"
          } : {}, each.key == "catalog" && var.photo_uploads != null ? {
          PHOTO_ORIGINAL_BUCKET = var.photo_uploads.original_bucket
          PHOTO_ACCESS_KEY_FILE = "/etc/photo-access/value"
          PHOTO_SECRET_KEY_FILE = "/etc/photo-secret/value"
        } : {})
        content {
          name  = env.key
          value = env.value
        }
      }
      volume_mounts {
        name       = "password"
        mount_path = "/etc/tireshop-password"
      }
      volume_mounts {
        name       = "ca"
        mount_path = "/etc/tireshop-ca"
      }
      dynamic "volume_mounts" {
        for_each = each.key == "catalog" ? local.photo_secrets : {}
        content {
          name       = volume_mounts.key
          mount_path = format("/etc/%s", volume_mounts.key)
        }
      }
      startup_probe {
        http_get { path = "/ready" }
        period_seconds    = 5
        timeout_seconds   = 2
        failure_threshold = 24
      }
      liveness_probe {
        http_get { path = "/health" }
        period_seconds = 30
      }
    }
    dynamic "volumes" {
      for_each = each.key == "catalog" ? local.photo_secrets : {}
      content {
        name = volumes.key
        secret {
          secret = volumes.value.id
          items {
            version = volumes.value.version
            path    = "value"
          }
        }
      }
    }
    volumes {
      name = "password"
      secret {
        secret = google_secret_manager_secret.runtime[each.key].secret_id
        items {
          version = var.secret_versions[each.key]
          path    = "password"
        }
      }
    }
    volumes {
      name = "ca"
      secret {
        secret = google_secret_manager_secret.runtime["ca"].secret_id
        items {
          version = var.secret_versions.ca
          path    = "ca.pem"
        }
      }
    }
  }
  depends_on = [google_secret_manager_secret_iam_member.password, google_secret_manager_secret_iam_member.ca, google_secret_manager_secret_iam_member.photo_upload]
}
# The gateway calls these services publicly. The application checks admin sessions.
resource "google_cloud_run_v2_service_iam_member" "public" {
  for_each = { for name, service in google_cloud_run_v2_service.api : name => service if !contains(var.public_without_invoker_iam, name) }
  project  = var.project_id
  location = each.value.location
  name     = each.value.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
output "registry" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.api.repository_id}"
}
output "service_urls" {
  value = { for name, service in google_cloud_run_v2_service.api : name => service.uri }
}
output "service_images" {
  description = "Digest-pinned image references from the Cloud Run service templates."
  value       = tomap({ for name, service in google_cloud_run_v2_service.api : name => service.template[0].containers[0].image })
}

variable "photo_uploads" {
  description = "Enable catalog uploads with a private originals bucket and two existing Secret Manager secrets."
  type = object({
    original_bucket    = string
    access_key_secret  = string
    secret_key_secret  = string
    access_key_version = string
    secret_key_version = string
  })
  default = null
}

locals {
  photo_secrets = var.photo_uploads == null ? {} : {
    "photo-access" = { id = var.photo_uploads.access_key_secret, version = var.photo_uploads.access_key_version }
    "photo-secret" = { id = var.photo_uploads.secret_key_secret, version = var.photo_uploads.secret_key_version }
  }
}

resource "google_secret_manager_secret_iam_member" "photo_upload" {
  for_each  = local.photo_secrets
  secret_id = each.value.id
  role      = "roles/secretmanager.secretAccessor"
  member    = format("serviceAccount:%s", google_service_account.api["catalog"].email)
}
