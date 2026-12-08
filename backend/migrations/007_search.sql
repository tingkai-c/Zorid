CREATE TABLE search_sources (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    source_key text NOT NULL,
    block_id uuid,
    version_id uuid,
    page integer CHECK (page > 0),
    title text NOT NULL,
    content text NOT NULL,
    embedding real[],
    embedding_profile text NOT NULL DEFAULT '',
    PRIMARY KEY (workspace_id, object_id, source_key),
    FOREIGN KEY (workspace_id, object_id) REFERENCES objects ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, object_id, version_id) REFERENCES file_versions ON DELETE CASCADE,
    CHECK ((page IS NULL) = (version_id IS NULL)),
    CHECK (block_id IS NULL OR version_id IS NULL),
    CHECK ((embedding IS NULL) = (embedding_profile = ''))
);
CREATE INDEX search_sources_file_version ON search_sources (workspace_id, object_id, version_id) WHERE version_id IS NOT NULL;

CREATE TABLE search_jobs (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'failed', 'completed')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    available_at timestamptz NOT NULL DEFAULT now(),
    last_error text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    lease uuid,
    lease_until timestamptz,
    PRIMARY KEY (workspace_id, object_id),
    FOREIGN KEY (workspace_id, object_id) REFERENCES objects ON DELETE CASCADE
);
CREATE INDEX search_jobs_active ON search_jobs (available_at, updated_at) WHERE state != 'completed';

ALTER TABLE file_extraction_jobs
    ADD COLUMN state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'failed', 'completed')),
    ADD COLUMN last_error text,
    ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN lease uuid,
    ADD COLUMN lease_until timestamptz;
CREATE INDEX file_extraction_active ON file_extraction_jobs (available_at, updated_at) WHERE state != 'completed';

CREATE FUNCTION queue_search_object(ws text, object uuid) RETURNS void LANGUAGE SQL AS $$
    INSERT INTO search_jobs (workspace_id, object_id) VALUES (ws, object)
    ON CONFLICT (workspace_id, object_id) DO UPDATE
    SET revision=search_jobs.revision+1, state='pending', attempts=0,
        available_at=now(), last_error=NULL, updated_at=now(), lease=NULL, lease_until=NULL;
$$;

CREATE FUNCTION queue_search_title() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.title IS NOT DISTINCT FROM OLD.title THEN
        RETURN NEW;
    END IF;
    PERFORM queue_search_object(NEW.workspace_id, NEW.id);
    DELETE FROM search_sources WHERE workspace_id=NEW.workspace_id AND object_id=NEW.id AND source_key='title';
    UPDATE search_sources SET title=NEW.title WHERE workspace_id=NEW.workspace_id AND object_id=NEW.id;
    RETURN NEW;
END;
$$;

CREATE TRIGGER queue_search_title AFTER INSERT OR UPDATE OF title ON objects
    FOR EACH ROW EXECUTE FUNCTION queue_search_title();

CREATE FUNCTION queue_search_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.sequence = OLD.sequence THEN
        RETURN NEW;
    END IF;
    PERFORM queue_search_object(NEW.workspace_id, NEW.object_id);
    DELETE FROM search_sources WHERE workspace_id=NEW.workspace_id AND object_id=NEW.object_id AND block_id IS NOT NULL;
    RETURN NEW;
END;
$$;

CREATE TRIGGER queue_search_document AFTER INSERT OR UPDATE OF sequence ON documents
    FOR EACH ROW EXECUTE FUNCTION queue_search_document();

INSERT INTO search_jobs (workspace_id, object_id) SELECT workspace_id, id FROM objects;

CREATE TABLE search_passages (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    source_key text NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal >= 0),
    content text NOT NULL,
    embedding real[] NOT NULL,
    embedding_profile text NOT NULL,
    PRIMARY KEY (workspace_id, object_id, source_key, ordinal),
    FOREIGN KEY (workspace_id, object_id, source_key) REFERENCES search_sources ON DELETE CASCADE
);

CREATE TABLE search_embedding_cache (
    workspace_id text NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    embedding_profile text NOT NULL,
    content_digest text NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
    embedding real[] NOT NULL,
    PRIMARY KEY (workspace_id, embedding_profile, content_digest)
);
