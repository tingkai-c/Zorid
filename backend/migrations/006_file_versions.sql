CREATE TABLE file_versions (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    sequence bigint NOT NULL CHECK (sequence > 0),
    filename text NOT NULL CHECK (length(filename) > 0),
    content_type text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    storage_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, object_id, id),
    UNIQUE (workspace_id, object_id, sequence),
    FOREIGN KEY (workspace_id, object_id) REFERENCES objects ON DELETE CASCADE
);

CREATE TABLE file_extraction_jobs (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    version_id uuid NOT NULL,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    available_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    PRIMARY KEY (workspace_id, object_id, version_id),
    FOREIGN KEY (workspace_id, object_id, version_id) REFERENCES file_versions ON DELETE CASCADE
);

CREATE INDEX file_extraction_pending ON file_extraction_jobs (available_at) WHERE completed_at IS NULL;
