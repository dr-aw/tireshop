variable "gateway_id" {
  description = "ID of the existing API Gateway."
  type        = string
  nullable    = false
}

variable "gateway_folder_id" {
  description = "Expected folder ID of the existing API Gateway."
  type        = string
  nullable    = false
}

variable "gateway_spec_path" {
  description = "Absolute path to the reviewed OpenAPI 3 export of the existing Gateway."
  type        = string
  nullable    = false
  sensitive   = true

  validation {
    condition = try(
      startswith(var.gateway_spec_path, "/") &&
      startswith(yamldecode(file(var.gateway_spec_path)).openapi, "3.") &&
      length(keys(yamldecode(file(var.gateway_spec_path)).paths)) > 0,
      false,
    )
    error_message = "Provide an absolute path to a readable OpenAPI 3 export with a nonempty paths map."
  }
}

variable "buckets" {
  description = "Map from existing Object Storage bucket names to their folder IDs."
  type        = map(string)
  nullable    = false

  validation {
    condition = length(var.buckets) > 0 && alltrue([
      for name, folder in var.buckets : can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", name)) && try(trimspace(folder) != "", false)
    ])
    error_message = "Specify at least one existing Object Storage bucket name and its folder ID."
  }
}

variable "bucket_iam" {
  description = "Optional map of existing buckets to service roles and their complete sets of direct members."
  type        = map(map(set(string)))
  default     = {}
  nullable    = false

  validation {
    condition = alltrue(flatten([
      for bucket, roles in var.bucket_iam : [
        contains(keys(var.buckets), bucket),
        try(alltrue([
          for role, members in roles : startswith(role, "storage.") && length(members) > 0
        ]), false)
      ]
    ]))
    error_message = "Bucket IAM entries must reference listed buckets and contain nonempty member sets for storage service roles."
  }
}
