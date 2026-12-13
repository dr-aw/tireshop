# Compare state with both the refreshed Cloud Run template and the saved plan.
def images: [.template[0].containers[].image];
($current[0].images) as $expected |
($expected | type == "object" and length > 0) and
([.resource_changes[] | select(.type == "google_cloud_run_v2_service") | .index] | sort) == ($expected | keys) and
all(.resource_changes[];
  if .type == "google_cloud_run_v2_service" then
    .index as $name |
    .address == ("google_cloud_run_v2_service.api[" + ($name | tojson) + "]") and
    .change.before.id == ("projects/tireshop-513806/locations/europe-west4/services/tireshop-" + $name) and
    (.change.actions == ["no-op"] or .change.actions == ["update"]) and
    ($expected[$name] | type == "string" and test("@sha256:[a-f0-9]{64}$")) and
    (.change.before | images) == [$expected[$name]] and
    (.change.after | images) == [$expected[$name]]
  else .change.actions == ["no-op"] end)
