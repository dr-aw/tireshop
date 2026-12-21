mock_provider "google" {}
variables {
  mode     = "release"
  image    = "europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  bundle   = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  versions = { password = "1", ca = "1" }
}
override_data {
  target = data.google_cloud_run_v2_job.live
  values = {
    template = [{ template = [{ containers = [{
      image = "europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
      env   = [{ name = "MIGRATION_BUNDLE", value = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd" }]
    }] }] }]
  }
}

run "existing_release_stays_manual" {
  command = plan
  assert {
    condition     = length(google_cloudbuild_trigger.candidate) == 0 && length(google_service_account.build) == 0 && output.inputs.image == var.image
    error_message = "An existing release must opt in explicitly."
  }
}
run "main_only_with_separate_approval" {
  command = plan
  variables {
    cloud_build_repository = "projects/tireshop-513806/locations/europe-west4/connections/github/repositories/dr-aw-tireshop"
  }
  assert {
    condition = (
      length(google_service_account.build) == 2 &&
      length(google_cloud_run_v2_job_iam_member.update) == 1 &&
      length(google_service_account_iam_member.attach) == 1 &&
      google_cloudbuild_trigger.candidate[0].repository_event_config[0].push[0].branch == "^main$" &&
      google_cloudbuild_trigger.promote[0].approval_config[0].approval_required &&
      google_cloudbuild_trigger.promote[0].included_files == google_cloudbuild_trigger.candidate[0].included_files &&
      !google_cloudbuild_trigger.promote[0].disabled &&
      google_artifact_registry_repository.base[0].docker_config[0].immutable_tags &&
      toset(google_project_iam_custom_role.update[0].permissions) == toset(["run.jobs.get", "run.jobs.update"])
    )
    error_message = "Restrict updates to the approved main promotion."
  }
  assert {
    condition = (
      endswith(output.inputs.image, "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc") &&
      output.inputs.bundle == "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd" &&
      google_cloud_run_v2_job.migrate[0].template[0].template[0].containers[0].image == output.inputs.image &&
      length(google_secret_manager_secret_iam_member.read) == 2
    )
    error_message = "Terraform must preserve the live image and hash without adding secret readers."
  }
}
run "pause_revokes_promotion" {
  command = plan
  variables {
    cloud_build_repository = "projects/tireshop-513806/locations/europe-west4/connections/github/repositories/dr-aw-tireshop"
    pause_builds           = true
  }
  assert {
    condition     = google_cloudbuild_trigger.promote[0].disabled && google_cloudbuild_trigger.candidate[0].disabled && length(google_cloud_run_v2_job_iam_member.update) == 0 && length(google_service_account_iam_member.attach) == 0
    error_message = "Pausing must remove update privileges without reverting the Job."
  }
}
