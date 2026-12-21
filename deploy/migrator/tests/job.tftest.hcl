mock_provider "google" {}

variables {
  image    = "europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  bundle   = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  versions = { password = "3", ca = "1" }
}

run "one_task_without_retries_or_override_rights" {
  command = plan
  assert {
    condition = (
      google_cloud_run_v2_job.migrate.template[0].task_count == 1 &&
      google_cloud_run_v2_job.migrate.template[0].template[0].max_retries == 0 &&
      google_cloud_run_v2_job.migrate.template[0].template[0].containers[0].image == var.image &&
      length(google_cloud_run_v2_job.migrate.template[0].template[0].volumes) == 2 &&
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
