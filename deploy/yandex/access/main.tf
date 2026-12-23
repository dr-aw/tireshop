terraform {
  required_version = ">= 1.13, < 2.0"

  backend "local" {}

  required_providers {
    yandex = {
      source  = "yandex-cloud/yandex"
      version = "0.268.0"
    }
  }
}

variable "github_subject" {
  type        = string
  nullable    = false
  description = "Exact main branch subject reported by Check Yandex Gateway."

  validation {
    condition = contains([
      "repo:dr-aw/tireshop:ref:refs/heads/main",
      "repo:dr-aw@170372128/tireshop@1425488627:ref:refs/heads/main",
    ], var.github_subject)
    error_message = "Use the exact dr-aw/tireshop main subject from setup."
  }
}

variable "gateway_origin" {
  type        = string
  nullable    = false
  description = "The gateway_default origin from services.json at the reviewed commit."
}

variable "gateway_folder_id" {
  type        = string
  nullable    = false
  description = "Expected folder of the existing API Gateway."
  validation {
    condition     = can(regex("^[a-z0-9]{20}$", var.gateway_folder_id))
    error_message = "Expected the Gateway folder ID."
  }
}

locals {
  gateway_id = regex("^https://([a-z0-9]{20})[.][a-z0-9-]+[.]apigw[.]yandexcloud[.]net$", var.gateway_origin)[0]
  issuer     = "https://token.actions.githubusercontent.com"
}

# Resolve the actual folder by Gateway ID. The owner's default folder may differ.
data "yandex_api_gateway" "storefront" {
  api_gateway_id = local.gateway_id
  folder_id      = var.gateway_folder_id

  lifecycle {
    postcondition {
      condition = (
        "https://${self.domain}" == var.gateway_origin &&
        self.folder_id == var.gateway_folder_id
      )
      error_message = "Gateway domain or folder does not match the expected deployment."
    }
  }
}

resource "yandex_iam_service_account" "checker" {
  name        = "tireshop-gateway-checker"
  folder_id   = data.yandex_api_gateway.storefront.folder_id
  description = "GitHub Actions read-only Gateway comparison"

  lifecycle {
    prevent_destroy = true
  }
}

resource "yandex_iam_workload_identity_oidc_federation" "github" {
  name      = "tireshop-github"
  folder_id = data.yandex_api_gateway.storefront.folder_id
  issuer    = local.issuer
  audiences = ["https://github.com/dr-aw/tireshop"]
  jwks_url  = "${local.issuer}/.well-known/jwks"
  disabled  = false

  lifecycle {
    prevent_destroy = true
  }
}

resource "yandex_iam_workload_identity_federated_credential" "main" {
  service_account_id  = yandex_iam_service_account.checker.id
  federation_id       = yandex_iam_workload_identity_oidc_federation.github.id
  external_subject_id = var.github_subject
}

# Add only this member. Never replace the full set of viewers.
resource "yandex_api_gateway_iam_member" "checker" {
  api_gateway_id = data.yandex_api_gateway.storefront.api_gateway_id
  role           = "api-gateway.viewer"
  member         = "serviceAccount:${yandex_iam_service_account.checker.id}"
}

output "checker_id" {
  value       = yandex_iam_service_account.checker.id
  description = "GitHub repository variable YC_GATEWAY_CHECKER_ID."
}

output "recovery_ids" {
  description = "Account, federation and credential IDs for restoring the local state."
  value = [
    yandex_iam_service_account.checker.id,
    yandex_iam_workload_identity_oidc_federation.github.id,
    yandex_iam_workload_identity_federated_credential.main.id,
  ]
}
