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
