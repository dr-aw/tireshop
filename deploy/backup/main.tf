# Owner-only state. Never use the application deployer's backend or the archive bucket.
terraform {
  required_version = ">= 1.13, < 2.0"
  backend "gcs" {
    prefix = "tireshop/backup"
  }
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "7.0.0"
    }
  }
}

locals {
  project = "tireshop-513806"
  region  = "europe-west4"
}

provider "google" {
  project = local.project
  region  = local.region
}

# Only metadata belongs to Terraform. The owner supplies the password separately.
resource "google_secret_manager_secret" "password" {
  secret_id = "tireshop-backup-password"
  replication {
    user_managed {
      replicas {
        location = local.region
      }
    }
  }
  lifecycle { prevent_destroy = true }
}

resource "google_storage_bucket" "archives" {
  name                        = "${local.project}-aiven-backups"
  location                    = local.region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  lifecycle_rule {
    action { type = "Delete" }
    condition { age = 7 }
  }
  soft_delete_policy {
    retention_duration_seconds = 604800
  }
  lifecycle { prevent_destroy = true }
}
