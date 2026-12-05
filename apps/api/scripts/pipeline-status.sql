WITH routes AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS route(consumer text, routing_key text)
),
pending AS (
  SELECT 'outbox' AS check_name, o.routing_key AS target, min(o.created_at) AS oldest
  FROM kh_pipeline_outbox o
  WHERE o.published_at IS NULL AND o.created_at <= statement_timestamp() - $2 * interval '1 second'
  GROUP BY o.routing_key
  UNION ALL
  SELECT 'delivery', routes.consumer, min(o.published_at)
  FROM kh_pipeline_outbox o
  JOIN routes ON routes.routing_key = o.routing_key
  LEFT JOIN kh_pipeline_receipt r ON r.consumer = routes.consumer AND r.event_id = o.event_id
  WHERE o.published_at <= statement_timestamp() - $2 * interval '1 second'
    AND (r.event_id IS NULL OR (r.status IN ('PENDING', 'RETRY') AND r.attempt < o.attempt))
  GROUP BY routes.consumer
  UNION ALL
  SELECT 'parse', p.state, min(p.created_at)
  FROM kh_document_parse_task p
  WHERE p.state IN ('queued', 'running') AND p.created_at <= statement_timestamp() - $3 * interval '1 second'
  GROUP BY p.state
)
SELECT check_name, target, floor(extract(epoch FROM statement_timestamp() - oldest))::int AS value
FROM pending
UNION ALL
SELECT 'dead_letter', consumer, count(*)::int
FROM kh_pipeline_receipt
WHERE status = 'DEAD' AND updated_at >= statement_timestamp() - $4 * interval '1 second'
GROUP BY consumer
UNION ALL
SELECT 'parse_failed', state, count(*)::int
FROM kh_document_parse_task
WHERE state = 'failed' AND finished_at >= statement_timestamp() - $4 * interval '1 second'
GROUP BY state
ORDER BY check_name, target;
