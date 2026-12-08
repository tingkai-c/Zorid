ALTER TABLE objects
  ADD COLUMN kind text NOT NULL DEFAULT 'document',
  ADD COLUMN properties jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN columns uuid[] NOT NULL DEFAULT '{}';

CREATE TABLE property_definitions (
  workspace_id text NOT NULL REFERENCES workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name)>0),
  value_type text NOT NULL CHECK (value_type IN ('text','date','number','boolean','reference')),
  multiple boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1,
  PRIMARY KEY(workspace_id,id)
);

-- A NULL property_id denotes the built-in multi-value collections reference.
CREATE TABLE object_references (
  workspace_id text NOT NULL,
  object_id uuid NOT NULL,
  property_id uuid,
  target_id uuid NOT NULL,
  position integer NOT NULL,
  UNIQUE NULLS NOT DISTINCT (workspace_id,object_id,property_id,target_id),
  FOREIGN KEY(workspace_id,object_id) REFERENCES objects ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,target_id) REFERENCES objects,
  FOREIGN KEY(workspace_id,property_id) REFERENCES property_definitions
);
CREATE INDEX object_reference_reverse ON object_references(workspace_id,target_id,property_id,object_id);
CREATE VIEW collection_members AS SELECT workspace_id,object_id,target_id AS collection_id
  FROM object_references WHERE property_id IS NULL;

ALTER TABLE object_operations ALTER COLUMN object_id DROP NOT NULL;
ALTER TABLE object_operations DROP CONSTRAINT object_operations_action_check;

CREATE VIEW object_details AS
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
         ORDER BY r.position) AS collections
FROM objects o;
