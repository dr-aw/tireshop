-- Keep the first line of the encrypted stream independent of application data types.
-- The caller supplies the statement terminator (either ; or psql's \gset).
SELECT concat_ws('|', 'tireshop-v1',
  (SELECT max(version_id) FROM catalog.goose_db_version WHERE is_applied),
  (SELECT max(version_id) FROM requests.goose_db_version WHERE is_applied),
  (SELECT max(version_id) FROM exchange.goose_db_version WHERE is_applied),
  orders.rows, orders.total, items.rows, items.total,
  (SELECT count(*) FROM catalog.products),
  (SELECT count(*) FROM exchange.imports)) AS summary
FROM (SELECT count(*) AS rows, coalesce(sum(total_rub),0) AS total FROM requests.requests) orders
CROSS JOIN (SELECT count(*) AS rows, coalesce(sum(total_rub),0) AS total FROM requests.request_items) items
