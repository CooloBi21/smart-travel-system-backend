
-- STS-DATA-02: Dynamic travel style catalog.
-- Independent of payment gateway lifecycle migration 014.

-- 1. Create shared travel style catalog.

CREATE TABLE public.travel_styles (
    code VARCHAR(30) PRIMARY KEY,

    name VARCHAR(120) NOT NULL,

    description TEXT,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT ck_travel_styles_code_format
        CHECK (
            code ~ '^[A-Z][A-Z0-9_]*$'
        ),

    CONSTRAINT ck_travel_styles_name
        CHECK (
            LENGTH(BTRIM(name)) > 0
        )
);

-- 2. Reuse the existing timestamp function.

CREATE TRIGGER trg_travel_styles_updated_at
BEFORE UPDATE ON public.travel_styles
FOR EACH ROW
EXECUTE FUNCTION public.update_timestamp();

-- 3. Preserve the five existing travel style codes.

INSERT INTO public.travel_styles (
    code,
    name,
    description
)
VALUES
    (
        'BEACH',
        'Biển',
        'Du lịch biển, đảo và các hoạt động ven biển'
    ),
    (
        'CULTURE',
        'Văn hóa',
        'Tham quan di sản và văn hóa địa phương'
    ),
    (
        'EXPLORE',
        'Khám phá',
        'Khám phá thiên nhiên và trải nghiệm mới'
    ),
    (
        'RELAX',
        'Nghỉ dưỡng',
        'Thư giãn và nghỉ ngơi'
    ),
    (
        'ADVENTURE',
        'Mạo hiểm',
        'Các hoạt động phiêu lưu và thử thách'
    );

-- 4. Add foreign keys before removing old checks.

ALTER TABLE public.tours
ADD CONSTRAINT fk_tours_travel_style
FOREIGN KEY (travel_style)
REFERENCES public.travel_styles(code)
ON UPDATE RESTRICT
ON DELETE RESTRICT;

ALTER TABLE public.user_preferences
ADD CONSTRAINT fk_user_preferences_travel_style
FOREIGN KEY (travel_style)
REFERENCES public.travel_styles(code)
ON UPDATE RESTRICT
ON DELETE RESTRICT;

-- 5. Remove the fixed five-code restrictions.

ALTER TABLE public.tours
DROP CONSTRAINT ck_tours_travel_style;

ALTER TABLE public.user_preferences
DROP CONSTRAINT ck_user_preferences_travel_style;
