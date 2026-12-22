# Mocked plans only: no GCP credentials or resource creation.
mock_provider "google" {}

run "foundation_has_no_running_services" {
  command = plan
  assert {
    condition     = length(google_cloud_run_v2_service.api) == 0
    error_message = "First apply must not start services before secrets/migrations are ready."
  }
}

run "deployment_preserves_public_access_modes" {
  command = plan
  variables {
    deploy_services            = true
    public_without_invoker_iam = ["catalog"]
    images = {
      catalog  = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/catalog@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      requests = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/requests@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  }
  assert {
    condition = (
      google_cloud_run_v2_service.api["catalog"].invoker_iam_disabled &&
      !google_cloud_run_v2_service.api["requests"].invoker_iam_disabled &&
      toset(keys(google_cloud_run_v2_service_iam_member.public)) == toset(["requests"])
    )
    error_message = "Only services with the Invoker IAM check enabled should need the public IAM member."
  }
}

run "deployment_rejects_missing_images" {
  command = plan
  variables {
    deploy_services = true
  }
  expect_failures = [var.images]
}

run "deployment_uses_pinned_images" {
  command = plan
  variables {
    deploy_services      = true
    cloud_run_region     = "europe-west4"
    enable_public_media  = true
    requests_service_url = "https://requests.example.run.app"
    images = {
      catalog  = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/catalog@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      requests = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/requests@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  }
  assert {
    condition     = output.service_images == var.images
    error_message = "The release output must report both configured image digests."
  }
  assert {
    condition = alltrue([
      for service in google_cloud_run_v2_service.api : anytrue([
        for env in service.template[0].containers[0].env :
        env.name == "APP_ORIGINS" && env.value == join(",", [
          for key in ["gateway_default", "storefront_www", "gateway"] :
          jsondecode(file("../environments/services.json"))[key]
        ])
      ])
    ])
    error_message = "Every API must allow the approved storefront and gateway origins."
  }
  assert {
    condition = alltrue(concat(
      [for service in google_cloud_run_v2_service.api : service.location == "europe-west4"],
      [for member in google_cloud_run_v2_service_iam_member.public : member.location == "europe-west4"],
    ))
    error_message = "Cloud Run services and their IAM members must use the selected Cloud Run region."
  }
  assert {
    condition = (
      google_artifact_registry_repository.api.location == "asia-southeast1" &&
      lower(google_storage_bucket.media[0].location) == "asia-southeast1"
    )
    error_message = "Changing Cloud Run's region must preserve the registry and media bucket locations."
  }
  assert {
    condition = alltrue([
      for name, service in google_cloud_run_v2_service.api :
      service.scaling[0].max_instance_count == 3 &&
      service.template[0].scaling[0].max_instance_count == 2 &&
      service.template[0].containers[0].name == "${name}-1"
    ])
    error_message = "Keep the service and revision limits and the names of the imported containers."
  }
  assert {
    condition = anytrue([
      for env in google_cloud_run_v2_service.api["catalog"].template[0].containers[0].env :
      env.name == "ADMIN_SESSION_URL" && env.value == "https://requests.example.run.app/api/admin/session"
    ])
    error_message = "Catalog must validate sessions through the configured requests service."
  }
}

run "exchange_prepares_secrets_without_starting_worker" {
  command = plan
  variables {
    prepare_exchange = true
  }
  assert {
    condition = (
      contains(keys(google_secret_manager_secret.runtime), "exchange") &&
      contains(keys(google_secret_manager_secret.runtime), "exchange-token") &&
      toset(keys(google_secret_manager_secret_iam_member.exchange_token)) == toset(["catalog", "exchange"]) &&
      length(google_cloud_run_v2_service.api) == 0
    )
    error_message = "Exchange preparation must allow the operator to populate secrets before the service starts."
  }
}

run "exchange_uses_isolated_runtime_and_request_based_billing" {
  command = plan
  variables {
    deploy_services          = true
    prepare_exchange         = true
    catalog_service_url      = "https://catalog.example.run.app"
    requests_service_url     = "https://requests.example.run.app"
    exchange_secret_versions = { password = "1", token = "2" }
    images = {
      catalog  = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/catalog@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      requests = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/requests@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      exchange = "asia-southeast1-docker.pkg.dev/tireshop-513806/tireshop/exchange@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
    }
  }
  assert {
    condition = (
      output.service_images == var.images &&
      google_cloud_run_v2_service.api["exchange"].scaling[0].min_instance_count == 0 &&
      google_cloud_run_v2_service.api["exchange"].scaling[0].max_instance_count == 1 &&
      google_cloud_run_v2_service.api["exchange"].template[0].containers[0].resources[0].cpu_idle
    )
    error_message = "Exchange must use request-based billing and scale between zero and one instance."
  }
  assert {
    condition = alltrue([
      for name in ["catalog", "exchange"] : anytrue([
        for volume in google_cloud_run_v2_service.api[name].template[0].volumes :
        volume.name == "exchange-token" && one(volume.secret[0].items).version == "2"
      ])
    ])
    error_message = "Catalog and exchange must mount the same pinned token version."
  }
  assert {
    condition = alltrue([
      for name, value in {
        PGUSER               = "defaultdb_exchange_login"
        EXCHANGE_CATALOG_URL = "https://catalog.example.run.app"
        ADMIN_SESSION_URL    = "https://requests.example.run.app/api/admin/session"
        } : anytrue([
          for env in google_cloud_run_v2_service.api["exchange"].template[0].containers[0].env :
          env.name == name && env.value == value
      ])
    ])
    error_message = "Exchange must use its own database role and the existing catalog and requests endpoints."
  }
}

run "photo_uploads_keep_request_based_billing" {
  command = plan
  variables {
    deploy_services = true
    images = {
      catalog  = "europe-west4-docker.pkg.dev/test/api/catalog@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      requests = "europe-west4-docker.pkg.dev/test/api/requests@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
    photo_uploads = {
      original_bucket    = "private-test-originals"
      access_key_secret  = "test-photo-key-id"
      secret_key_secret  = "test-photo-key-secret"
      access_key_version = "1"
      secret_key_version = "1"
    }
  }
  assert {
    condition = (
      length(google_secret_manager_secret_iam_member.photo_upload) == 2 &&
      google_cloud_run_v2_service.api["catalog"].scaling[0].min_instance_count == 0 &&
      google_cloud_run_v2_service.api["catalog"].template[0].containers[0].resources[0].cpu_idle &&
      google_cloud_run_v2_service.api["requests"].template[0].containers[0].resources[0].cpu_idle
    )
    error_message = "Photo uploads must keep request-based billing and allow catalog to scale to zero."
  }
}

run "refuse_enabled_services_without_images" {
  command = plan
  variables {
    deploy_services = true
  }
  expect_failures = [var.images]
}
