# Opt in after the owner has provisioned and exercised the production Job.
variable "cloud_build_repository" {
  type    = string
  default = ""
  validation {
    condition     = var.cloud_build_repository == "" || can(regex("^projects/tireshop-513806/locations/europe-west4/connections/[a-zA-Z0-9_-]+/repositories/[a-zA-Z0-9_.-]+$", var.cloud_build_repository))
    error_message = "Use the linked regional Cloud Build repository for dr-aw/tireshop."
  }
}

variable "pause_builds" {
  type    = bool
  default = false
}

locals {
  linked         = var.cloud_build_repository != ""
  active         = local.linked && var.mode == "release" && !var.pause_builds
  build_accounts = local.linked ? toset(["builder", "promoter"]) : toset([])
  migration_paths = [
    "migrations/**/*.sql", "deploy/environments/production.json", "mise.lock",
    "deploy/migrator/Dockerfile", "deploy/migrator/bundle.sh", "deploy/migrator/cloud-build.sh",
    "deploy/migrator/goose.sh", "deploy/migrator/locked.sh", "scripts/aiven-migrate.sh",
    ".github/scripts/release-policy.sh"
  ]
  registry = "europe-west4-docker.pkg.dev/tireshop-513806/migrations/migrator"
  # Read only the image and its matching bundle from the live Job. Keep all
  # other settings (especially the secret versions) under Terraform control.
  use_live = local.linked && var.mode == "release"
  live     = local.use_live ? data.google_cloud_run_v2_job.live[0].template[0].template[0].containers[0] : null
  image    = local.use_live ? local.live.image : var.image
  bundle   = local.use_live ? one([for e in local.live.env : e.value if e.name == "MIGRATION_BUNDLE"]) : var.bundle
}

data "google_cloud_run_v2_job" "live" {
  count    = local.use_live ? 1 : 0
  name     = "tireshop-migrator"
  location = "europe-west4"
  lifecycle {
    postcondition {
      condition = (
        can(regex("^europe-west4-docker[.]pkg[.]dev/tireshop-513806/migrations/migrator@sha256:[a-f0-9]{64}$", self.template[0].template[0].containers[0].image)) &&
        can(regex("^[a-f0-9]{64}$", one([for e in self.template[0].template[0].containers[0].env : e.value if e.name == "MIGRATION_BUNDLE"])))
      )
      error_message = "Check the live migrator digest and bundle before changing infrastructure."
    }
  }
}

resource "google_project_service" "build" {
  count              = local.linked ? 1 : 0
  service            = "cloudbuild.googleapis.com"
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "base" {
  count         = local.linked ? 1 : 0
  location      = "europe-west4"
  repository_id = "migration-base"
  format        = "DOCKER"
  docker_config { immutable_tags = true }
  lifecycle { prevent_destroy = true }
}

resource "google_service_account" "build" {
  for_each   = local.build_accounts
  account_id = "tireshop-migration-${each.key}"
}
resource "google_project_iam_member" "logs" {
  for_each = local.build_accounts
  project  = "tireshop-513806"
  role     = "roles/logging.logWriter"
  member   = "serviceAccount:${google_service_account.build[each.key].email}"
}
resource "google_artifact_registry_repository_iam_member" "publish" {
  for_each   = local.linked ? toset(["migration-base", "migrations"]) : toset([])
  location   = "europe-west4"
  repository = each.key
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.build["builder"].email}"
  depends_on = [google_artifact_registry_repository.base, google_artifact_registry_repository.migrations]
}
resource "google_artifact_registry_repository_iam_member" "inspect" {
  count      = local.linked ? 1 : 0
  location   = "europe-west4"
  repository = google_artifact_registry_repository.migrations.repository_id
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.build["promoter"].email}"
}

resource "google_project_iam_custom_role" "receipts" {
  count       = local.linked ? 1 : 0
  role_id     = "tireshopMigrationResults"
  title       = "Read migration build results and operation status"
  permissions = ["cloudbuild.builds.get", "cloudbuild.builds.list", "run.operations.get"]
  depends_on  = [google_project_service.build]
}
resource "google_project_iam_member" "receipts" {
  count   = local.linked ? 1 : 0
  project = "tireshop-513806"
  role    = google_project_iam_custom_role.receipts[0].name
  member  = "serviceAccount:${google_service_account.build["promoter"].email}"
}
resource "google_project_iam_custom_role" "update" {
  count       = local.linked ? 1 : 0
  role_id     = "tireshopMigrationJobUpdate"
  title       = "Update the migration Job"
  permissions = ["run.jobs.get", "run.jobs.update"]
}
resource "google_cloud_run_v2_job_iam_member" "update" {
  count    = local.active ? 1 : 0
  location = "europe-west4"
  name     = google_cloud_run_v2_job.migrate[0].name
  role     = google_project_iam_custom_role.update[0].name
  member   = "serviceAccount:${google_service_account.build["promoter"].email}"
}
resource "google_service_account_iam_member" "attach" {
  count              = local.active ? 1 : 0
  service_account_id = google_service_account.migrator.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.build["promoter"].email}"
}

resource "google_cloudbuild_trigger" "candidate" {
  count           = local.linked ? 1 : 0
  name            = "tireshop-migration-build"
  location        = "europe-west4"
  disabled        = !local.active
  included_files  = local.migration_paths
  service_account = google_service_account.build["builder"].id
  repository_event_config {
    repository = var.cloud_build_repository
    push { branch = "^main$" }
  }
  build {
    step {
      name       = "gcr.io/cloud-builders/docker@sha256:437b6f5371dbf48293e0c5188fb2fe2a3ac2413359b643dcff6d24c099dc7dc6"
      entrypoint = "bash"
      args       = ["deploy/migrator/cloud-build.sh"]
      env        = ["REVISION=$COMMIT_SHA", "DOCKER_BUILDKIT=1"]
    }
    images = ["${local.registry}:$COMMIT_SHA"]
    options { logging = "CLOUD_LOGGING_ONLY" }
  }
  depends_on = [google_project_service.build, google_project_iam_member.logs, google_artifact_registry_repository_iam_member.publish]
}

resource "google_cloudbuild_trigger" "promote" {
  count           = local.linked ? 1 : 0
  name            = "tireshop-migration-approve"
  location        = "europe-west4"
  disabled        = !local.active
  included_files  = local.migration_paths
  service_account = google_service_account.build["promoter"].id
  approval_config { approval_required = true }
  repository_event_config {
    repository = var.cloud_build_repository
    push { branch = "^main$" }
  }
  build {
    step {
      # Node 24.22.0 bookworm-slim. No repo script is executed with Job update privileges.
      name       = "docker.io/library/node@sha256:91acba91b842bec0bf7ea6f5e09c644c7ccad72c4996ed9616d861d1c7cd60d4"
      dir        = "/tmp"
      entrypoint = "node"
      args       = ["--input-type=module", "--eval", "${replace(file("${path.module}/promote.mjs"), "$", "$$")}\nawait promote(process.env);"]
      env        = ["REVISION=$COMMIT_SHA", "BRANCH=$BRANCH_NAME", "BUILDER_ID=${google_cloudbuild_trigger.candidate[0].trigger_id}"]
    }
    options { logging = "CLOUD_LOGGING_ONLY" }
  }
  depends_on = [google_project_iam_member.receipts, google_cloud_run_v2_job_iam_member.update, google_service_account_iam_member.attach, google_artifact_registry_repository_iam_member.inspect]
}
