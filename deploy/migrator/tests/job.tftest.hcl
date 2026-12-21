mock_provider "google" {}

variables {
  mode     = "release"
  image    = "europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  bundle   = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  versions = { password = "3", ca = "1" }
}

run "one_task_without_retries_or_override_rights" {
  command = plan
  assert {
    condition = (
      google_cloud_run_v2_job.migrate[0].template[0].task_count == 1 &&
      google_cloud_run_v2_job.migrate[0].template[0].template[0].max_retries == 0 &&
      google_cloud_run_v2_job.migrate[0].template[0].template[0].containers[0].image == var.image &&
      length(google_cloud_run_v2_job.migrate[0].template[0].template[0].volumes) == 2 &&
      toset([for grant in google_cloud_run_v2_job_iam_member.release : grant.role]) == toset(["roles/run.viewer", "roles/run.invoker"])
    )
    error_message = "Only invoke and inspect one pinned task."
  }
}
run "reject_mutable_image" {
  command = plan
  variables {
    image = "europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator:latest"
  }
  expect_failures = [var.image]
}
run "reject_unpinned_secret" {
  command = plan
  variables {
    versions = { password = "latest", ca = "1" }
  }
  expect_failures = [var.versions]
}

run "prepare_without_secret_data_or_job" {
  command = plan
  variables {
    mode     = "prepare"
    versions = null
    image    = null
    bundle   = null
  }
  assert {
    condition = (
      google_artifact_registry_repository.migrations.repository_id == "migrations" &&
      google_secret_manager_secret.password.secret_id == "tireshop-migration-password" &&
      length(google_secret_manager_secret_iam_member.read) == 0 &&
      length(google_cloud_run_v2_job.migrate) == 0 &&
      length(google_cloud_run_v2_job_iam_member.release) == 0
    )
    error_message = "Prepare only the registry, account and empty password secret."
  }
}

run "check_before_allowing_writes" {
  command = plan
  variables { mode = "check" }
  assert {
    condition = (
      endswith(google_cloud_run_v2_job.migrate[0].template[0].template[0].containers[0].args[1], "aiven-migrate.sh check") &&
      length(google_cloud_run_v2_job_iam_member.release) == 0 &&
      length(google_secret_manager_secret_iam_member.read) == 2 &&
      alltrue([for v in google_cloud_run_v2_job.migrate[0].template[0].template[0].volumes : v.secret[0].items[0].version == var.versions[v.name]])
    )
    error_message = "Check the approved versions without CD permissions or up-to."
  }
}

run "owner_only_migration" {
  command = plan
  variables { mode = "migrate" }
  assert {
    condition = (
      length(google_cloud_run_v2_job.migrate[0].template[0].template[0].containers[0].command) == 0 &&
      length(google_cloud_run_v2_job.migrate[0].template[0].template[0].containers[0].args) == 0 &&
      length(google_cloud_run_v2_job_iam_member.release) == 0
    )
    error_message = "Use the approved entrypoint without granting the deployer access."
  }
}

run "reject_incomplete_deployment" {
  command = plan
  variables { bundle = null }
  expect_failures = [var.bundle]
}
