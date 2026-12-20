terraform {
  required_version = ">= 1.13, < 2.0"

  required_providers {
    yandex = {
      source  = "yandex-cloud/yandex"
      version = "0.268.0"
    }
  }
}

provider "yandex" {
  folder_id = var.gateway_folder_id
}

# The provider has no importer for the API Gateway resource. Keep it read-only.
data "yandex_api_gateway" "storefront" {
  api_gateway_id = var.gateway_id
  folder_id      = var.gateway_folder_id

  lifecycle {
    postcondition {
      condition     = self.folder_id == var.gateway_folder_id
      error_message = "The API Gateway belongs to a different folder."
    }
  }
}

resource "yandex_storage_bucket" "existing" {
  for_each = var.buckets

  bucket        = each.key
  folder_id     = each.value
  force_destroy = false

  lifecycle {
    prevent_destroy = true
    # Import bucket identity without reconciling settings such as ACL, CORS or versioning.
    ignore_changes = all

    postcondition {
      condition     = self.bucket == each.key && self.folder_id == each.value
      error_message = "The imported bucket name or folder does not match the inventory."
    }
  }
}

locals {
  bucket_role_bindings = flatten([
    for bucket, roles in var.bucket_iam : [
      for role, members in roles : {
        bucket  = bucket
        role    = role
        members = members
      }
    ]
  ])
}

# Each entry manages every direct member of one existing service role on one bucket.
resource "yandex_storage_bucket_iam_binding" "existing" {
  for_each = {
    for binding in local.bucket_role_bindings : "${binding.bucket}/${binding.role}" => binding
  }

  bucket  = yandex_storage_bucket.existing[each.value.bucket].bucket
  role    = each.value.role
  members = each.value.members

  lifecycle {
    prevent_destroy = true
  }
}
