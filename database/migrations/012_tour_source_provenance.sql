-- Smart Travel System
-- Additive provenance for externally collected tour catalog records.

ALTER TABLE public.tours
    ADD COLUMN source_provider VARCHAR(50),
    ADD COLUMN source_tour_code VARCHAR(180),
    ADD COLUMN source_url TEXT,
    ADD COLUMN source_collected_at TIMESTAMPTZ;

ALTER TABLE public.tours
    ADD CONSTRAINT ck_tours_source_provider_not_blank
        CHECK (source_provider IS NULL OR length(btrim(source_provider)) > 0),
    ADD CONSTRAINT ck_tours_source_tour_code_not_blank
        CHECK (source_tour_code IS NULL OR length(btrim(source_tour_code)) > 0),
    ADD CONSTRAINT ck_tours_source_url_not_blank
        CHECK (source_url IS NULL OR length(btrim(source_url)) > 0),
    ADD CONSTRAINT ck_tours_source_identity_complete
        CHECK (
            source_provider IS NULL
            OR source_tour_code IS NOT NULL
            OR source_url IS NOT NULL
        );

CREATE UNIQUE INDEX uq_tours_company_source_code
ON public.tours (company_id, source_provider, source_tour_code)
WHERE source_provider IS NOT NULL AND source_tour_code IS NOT NULL;

CREATE UNIQUE INDEX uq_tours_company_source_url
ON public.tours (company_id, source_provider, source_url)
WHERE source_provider IS NOT NULL AND source_url IS NOT NULL;

COMMENT ON COLUMN public.tours.source_provider IS
'Normalized external catalog provider code. NULL for STS-native tours.';

COMMENT ON COLUMN public.tours.source_tour_code IS
'Provider tour code or stable provider-side identifier when verified.';

COMMENT ON COLUMN public.tours.source_url IS
'Canonical public source URL with tracking parameters removed.';

COMMENT ON COLUMN public.tours.source_collected_at IS
'Timestamp of the last meaningful crawler insert or update.';
