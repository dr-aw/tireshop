mock_provider "google" {}

run "private_european_storage" {
  command = plan
  assert {
    condition = (
      google_storage_bucket.archives.name == "tireshop-513806-aiven-backups" &&
      lower(google_storage_bucket.archives.location) == "europe-west4" &&
      google_storage_bucket.archives.storage_class == "STANDARD" &&
      google_storage_bucket.archives.uniform_bucket_level_access &&
      google_storage_bucket.archives.public_access_prevention == "enforced" &&
      !google_storage_bucket.archives.force_destroy
    )
    error_message = "Keep the backup bucket private, regional and independent of Terraform state."
  }
  assert {
    condition = (
      one(one(google_storage_bucket.archives.lifecycle_rule).action).type == "Delete" &&
      one(one(google_storage_bucket.archives.lifecycle_rule).condition).age == 7 &&
      google_storage_bucket.archives.soft_delete_policy[0].retention_duration_seconds == 604800
    )
    error_message = "Keep seven days of live objects and seven days of soft delete."
  }
  assert {
    condition = (
      google_secret_manager_secret.password.secret_id == "tireshop-backup-password" &&
      one(google_secret_manager_secret.password.replication[0].user_managed[0].replicas).location == "europe-west4"
    )
    error_message = "Use an independent backup password replicated only in europe-west4."
  }
}
