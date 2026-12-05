-- Smart Travel System
-- Optional persistent cache for provider-generated tour embeddings.
-- Embeddings are JSONB so this migration does not require pgvector.

CREATE TABLE public.tour_embedding_cache (
    tour_id         INTEGER NOT NULL,
    model           VARCHAR(100) NOT NULL,
    content_hash    CHAR(64) NOT NULL,
    dimensions      INTEGER NOT NULL,
    embedding       JSONB NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT pk_tour_embedding_cache PRIMARY KEY (tour_id, model),
    CONSTRAINT fk_tour_embedding_cache_tours
        FOREIGN KEY (tour_id) REFERENCES public.tours(id) ON DELETE CASCADE,
    CONSTRAINT ck_tour_embedding_cache_dimensions CHECK (dimensions > 0),
    CONSTRAINT ck_tour_embedding_cache_array CHECK (jsonb_typeof(embedding) = 'array'),
    CONSTRAINT ck_tour_embedding_cache_hash CHECK (content_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX idx_tour_embedding_cache_updated_at
ON public.tour_embedding_cache (updated_at DESC);

COMMENT ON TABLE public.tour_embedding_cache IS
'Cached semantic tour embeddings, invalidated by normalized content hash and model.';
