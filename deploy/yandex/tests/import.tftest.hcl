mock_provider "yandex" {}

variables {
  gateway_id        = "fixture-gateway"
  gateway_folder_id = "fixture-folder"
  gateway_spec_path = abspath("tests/gateway.example.yaml")

  buckets = {
    example-tireshop-storefront = "fixture-folder"
  }
}

run "inventory_without_iam" {
  command = plan

  assert {
    condition = (
      data.yandex_api_gateway.storefront.api_gateway_id == "fixture-gateway" &&
      data.yandex_api_gateway.storefront.folder_id == "fixture-folder"
    )
    error_message = "The inventory must read the specified existing Gateway."
  }

  assert {
    condition = (
      yandex_storage_bucket.existing["example-tireshop-storefront"].force_destroy == false &&
      length(yandex_storage_bucket_iam_binding.existing) == 0
    )
    error_message = "The bucket inventory must not allow force destroy or infer IAM assignments."
  }
}

run "opt_in_to_existing_bucket_roles" {
  command = plan

  variables {
    bucket_iam = {
      example-tireshop-storefront = {
        "storage.viewer" = ["serviceAccount:fixture-gateway"]
        "storage.editor" = ["serviceAccount:fixture-publisher", "serviceAccount:fixture-backup"]
      }
    }
  }

  assert {
    condition = (
      length(yandex_storage_bucket_iam_binding.existing) == 2 &&
      yandex_storage_bucket_iam_binding.existing["example-tireshop-storefront/storage.viewer"].members == toset(["serviceAccount:fixture-gateway"]) &&
      yandex_storage_bucket_iam_binding.existing["example-tireshop-storefront/storage.editor"].members == toset(["serviceAccount:fixture-publisher", "serviceAccount:fixture-backup"])
    )
    error_message = "Explicit bindings must preserve the complete member set for each bucket role."
  }
}

run "documented_gateway_routes" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for path, service in {
        "/api/admin/exchange"  = "exchange"
        "/api/admin/materials" = "catalog"
        "/api/admin/products"  = "catalog"
        "/api/products"        = "catalog"
        "/api/admin"           = "requests"
        "/api/requests"        = "requests"
        } : [
        for suffix in ["", "/{rest+}"] :
        yamldecode(file(var.gateway_spec_path)).paths["${path}${suffix}"]["x-yc-apigateway-any-method"]["x-yc-apigateway-integration"].url ==
        "https://${service}.example.invalid${replace("${path}${suffix}", "{rest+}", "{rest}")}"
      ]
    ]))
    error_message = "The fixture must preserve the documented API paths and their upstreams."
  }

  assert {
    condition = alltrue([
      for path in ["/blog/{slug}", "/blog/{slug}/"] :
      yamldecode(file(var.gateway_spec_path)).paths[path].get["x-yc-apigateway-integration"].error_object.statusCode == 404
    ])
    error_message = "The fixture must return 404 for missing blog articles on both direct link forms."
  }
}

run "require_export" {
  command = plan

  variables {
    gateway_spec_path = abspath("tests/missing-export.yaml")
  }

  expect_failures = [var.gateway_spec_path]
}

run "revision_routes" {
  command = plan
  assert {
    condition = alltrue([
      for service in ["catalog", "requests", "exchange"] :
      yamldecode(file(var.gateway_spec_path)).paths["/api/${service}/revision"].get["x-yc-apigateway-integration"].url ==
      "https://${service}.example.invalid/api/${service}/revision"
    ])
    error_message = "Revision probes must reach their own services."
  }
}
