-- Keep the first line of the encrypted stream independent of application data types.
-- The caller supplies the statement terminator (either ; or psql's \gset).
SELECT concat_ws('|', 'tireshop-v1',
  (SELECT max(version_id) FROM catalog.goose_db_version WHERE is_applied),
  (SELECT max(version_id) FROM requests.goose_db_version WHERE is_applied),
  (SELECT max(version_id) FROM exchange.goose_db_version WHERE is_applied),
  (SELECT count(*) FROM requests.requests),
  (SELECT coalesce(sum(total_rub),0) FROM requests.requests),
  (SELECT count(*) FROM requests.request_items),
  (SELECT coalesce(sum(total_rub),0) FROM requests.request_items),
  (SELECT count(*) FROM catalog.products),
  (SELECT count(*) FROM exchange.imports)) AS summary
