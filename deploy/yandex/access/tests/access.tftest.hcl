mock_provider "yandex" {
  override_during = plan
  mock_resource "yandex_iam_service_account" {
    defaults = { id = "synthetic-checker" }
  }
  mock_resource "yandex_iam_workload_identity_oidc_federation" {
    defaults = { id = "synthetic-federation" }
  }
}

variables {
  gateway_folder_id = "abcdefghijklmnopqrst"
  gateway_origin    = "https://gggggggggggggggggggg.example.apigw.yandexcloud.net"
  github_subject    = "repo:dr-aw@170372128/tireshop@1425488627:ref:refs/heads/main"
}

override_data {
  target = data.yandex_api_gateway.storefront
  values = {
    domain = "gggggggggggggggggggg.example.apigw.yandexcloud.net"
  }
}

run "dedicated_identity_on_one_gateway" {
  command = plan
  assert {
    condition = (
      yandex_iam_service_account.checker.name == "tireshop-gateway-checker" &&
      yandex_iam_service_account.checker.folder_id == "abcdefghijklmnopqrst" &&
      yandex_iam_workload_identity_oidc_federation.github.folder_id == "abcdefghijklmnopqrst" &&
      yandex_iam_workload_identity_oidc_federation.github.disabled == false &&
      yandex_iam_workload_identity_oidc_federation.github.issuer == "https://token.actions.githubusercontent.com" &&
      yandex_iam_workload_identity_oidc_federation.github.jwks_url == "https://token.actions.githubusercontent.com/.well-known/jwks" &&
      yandex_iam_workload_identity_oidc_federation.github.audiences == toset(["https://github.com/dr-aw/tireshop"]) &&
      yandex_iam_workload_identity_federated_credential.main.external_subject_id == var.github_subject &&
      yandex_iam_workload_identity_federated_credential.main.federation_id == "synthetic-federation" &&
      yandex_iam_workload_identity_federated_credential.main.service_account_id == output.checker_id &&
      yandex_api_gateway_iam_member.checker.member == "serviceAccount:synthetic-checker" &&
      yandex_api_gateway_iam_member.checker.api_gateway_id == split(".", data.yandex_api_gateway.storefront.domain)[0] &&
      yandex_api_gateway_iam_member.checker.role == "api-gateway.viewer"
    )
    error_message = "Trust only the main branch and grant the new account read access on the existing Gateway."
  }
}

run "legacy_subject" {
  command = plan
  variables {
    github_subject = "repo:dr-aw/tireshop:ref:refs/heads/main"
  }
  assert {
    condition     = yandex_iam_workload_identity_federated_credential.main.external_subject_id == var.github_subject
    error_message = "The binding must use the actual subject from GitHub."
  }
}

run "refuse_other_branch" {
  command = plan
  variables {
    github_subject = "repo:dr-aw/tireshop:ref:refs/heads/dev"
  }
  expect_failures = [var.github_subject]
}

run "refuse_other_gateway" {
  command = plan
  override_data {
    target = data.yandex_api_gateway.storefront
    values = { domain = "other.invalid" }
  }
  expect_failures = [data.yandex_api_gateway.storefront]
}
