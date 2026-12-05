-- Smart Travel System
-- Immutable booking display data captured when a booking is created.

ALTER TABLE public.bookings
    ADD COLUMN tour_title_snapshot VARCHAR(255),
    ADD COLUMN company_name_snapshot VARCHAR(255),
    ADD COLUMN departure_date_snapshot DATE,
    ADD COLUMN duration_days_snapshot INTEGER,
    ADD COLUMN currency_snapshot VARCHAR(3),
    ADD COLUMN snapshot_version SMALLINT;

ALTER TABLE public.bookings
    ADD CONSTRAINT ck_bookings_snapshot_duration
        CHECK (
            duration_days_snapshot IS NULL
            OR duration_days_snapshot > 0
        ),
    ADD CONSTRAINT ck_bookings_snapshot_currency
        CHECK (
            currency_snapshot IS NULL
            OR currency_snapshot = 'VND'
        ),
    ADD CONSTRAINT ck_bookings_snapshot_complete
        CHECK (
            CASE
                WHEN snapshot_version IS NULL THEN
                    tour_title_snapshot IS NULL
                    AND company_name_snapshot IS NULL
                    AND departure_date_snapshot IS NULL
                    AND duration_days_snapshot IS NULL
                    AND currency_snapshot IS NULL
                WHEN snapshot_version = 1 THEN
                    tour_title_snapshot IS NOT NULL
                    AND length(btrim(tour_title_snapshot)) > 0
                    AND company_name_snapshot IS NOT NULL
                    AND length(btrim(company_name_snapshot)) > 0
                    AND departure_date_snapshot IS NOT NULL
                    AND duration_days_snapshot IS NOT NULL
                    AND duration_days_snapshot > 0
                    AND currency_snapshot IS NOT NULL
                    AND currency_snapshot = 'VND'
                ELSE FALSE
            END
        );

COMMENT ON COLUMN public.bookings.tour_title_snapshot IS
'Tour title captured atomically when the booking was created.';

COMMENT ON COLUMN public.bookings.company_name_snapshot IS
'Company name captured atomically when the booking was created.';

COMMENT ON COLUMN public.bookings.departure_date_snapshot IS
'Departure date captured atomically when the booking was created.';

COMMENT ON COLUMN public.bookings.duration_days_snapshot IS
'Tour duration captured atomically when the booking was created.';

COMMENT ON COLUMN public.bookings.currency_snapshot IS
'Currency of the booking unit price captured at booking creation.';

COMMENT ON COLUMN public.bookings.snapshot_version IS
'Snapshot schema version. NULL identifies a legacy booking without a historical snapshot.';
