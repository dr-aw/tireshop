# Accept only settings consumed by this Terraform root. Never export images,
# credentials, raw Terraform state, or unrelated variables.
def name: type=="string" and test("^[a-zA-Z0-9_-]{1,255}$");
def version: type=="string" and test("^[1-9][0-9]*$");
def url: type=="string" and test("^https://[a-z0-9.-]+[.]run[.]app$");
def runtime:
  ((has("release_token_sha256")|not) or
    (.release_token_sha256 | .=="" or (type=="string" and test("^[a-f0-9]{64}$")))) and
  (del(.release_token_sha256) | keys == ["catalog_service_url","enable_public_media","exchange_secret_versions",
    "photo_uploads","public_without_invoker_iam","requests_service_url",
    "secret_versions","storefront_dispatch_secret"]) and
  (.catalog_service_url|url) and (.requests_service_url|url) and
  (.enable_public_media|type=="boolean") and
  (.exchange_secret_versions|keys==["password","token"] and all(.[]; version)) and
  (.secret_versions|keys==["ca","catalog","requests"] and all(.[]; version)) and
  (.public_without_invoker_iam|type=="array" and all(.[]; .=="catalog" or .=="requests" or .=="exchange")) and
  (.storefront_dispatch_secret|.=="" or name) and
  (.photo_uploads|.==null or
    (keys==["access_key_secret","access_key_version","original_bucket","secret_key_secret","secret_key_version"] and
    (.original_bucket|name) and (.access_key_secret|name) and (.secret_key_secret|name) and
    (.access_key_version|version) and (.secret_key_version|version)));
def valid:
  del(.runtime)=={project_id:"tireshop-513806", region:"asia-southeast1", cloud_run_region:"europe-west4",
    deploy_services:true, prepare_exchange:true} and has("runtime") and
  (.runtime==null or (.runtime|runtime));
if $mode=="export" then
  .variables | map_values(.value) | del(.images) |
  {project_id,region,cloud_run_region,deploy_services,prepare_exchange} as $fixed |
  $fixed + {runtime:del(.project_id,.region,.cloud_run_region,.deploy_services,.prepare_exchange)}
else . end |
if valid and ($mode=="check" or .runtime!=null) then
  if $mode=="render" then del(.runtime)+.runtime else . end
else error("Cloud Run configuration incomplete or outside the allowed schema") end
