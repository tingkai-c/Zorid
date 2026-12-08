ALTER TABLE objects
  ADD COLUMN property_versions jsonb NOT NULL DEFAULT '{}';

CREATE OR REPLACE VIEW object_details AS
SELECT o.workspace_id,o.id,o.title,o.version,o.kind,o.columns,
       o.properties || COALESCE((
         SELECT jsonb_object_agg(v.property_id::text,v.value)
         FROM (
           SELECT r.property_id, CASE WHEN p.multiple THEN jsonb_agg(r.target_id ORDER BY r.position)
             ELSE jsonb_agg(r.target_id ORDER BY r.position)->0 END AS value
           FROM object_references r JOIN property_definitions p ON p.workspace_id=r.workspace_id AND p.id=r.property_id
           WHERE r.workspace_id=o.workspace_id AND r.object_id=o.id GROUP BY r.property_id,p.multiple
         ) v
       ),'{}'::jsonb) AS properties,
       ARRAY(SELECT r.target_id FROM object_references r
         WHERE r.workspace_id=o.workspace_id AND r.object_id=o.id AND r.property_id IS NULL
         ORDER BY r.position) AS collections,
       o.property_versions
FROM objects o;
