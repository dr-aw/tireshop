#!/usr/bin/env bash

storefront_objects() {
  # JSON output lets the AWS CLI collect every page before applying the query.
  aws s3api list-objects-v2 --bucket "$BUCKET" --output json \
    --query 'Contents[].{key:Key,etag:ETag,size:Size}' |
    jq -e '
      (. // []) | map(
        select(.key != "publication.json") |
        if (.key | type == "string") and (.etag | type == "string" and length > 0)
          and (.size | type == "number" and . >= 0) then
          {key, value: {etag, size}}
        else error("Invalid Object Storage listing") end
      ) | from_entries
    '
}
