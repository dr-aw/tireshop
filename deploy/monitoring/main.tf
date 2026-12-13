terraform {
  required_version = ">= 1.13, < 2.0"
  backend "gcs" {
    prefix = "tireshop/monitoring"
  }

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "7.0.0"
    }
    grafana = {
      source  = "grafana/grafana"
      version = "5.2.0"
    }
  }
}

provider "google" {
  project = local.project
}

# GRAFANA_URL and GRAFANA_AUTH come from the monitoring environment.
provider "grafana" {}

locals {
  project  = "tireshop-513806"
  location = "europe-west4"
  services = ["tireshop-catalog", "tireshop-requests", "tireshop-exchange"]
}
