-- Keep migration 018 and all pre-existing applications intact.
-- NULL identifies a legacy 018 application; new submissions always bind the JWT user.
ALTER TABLE public.company_applications
  ADD COLUMN applicant_user_id integer REFERENCES public.users(id) ON DELETE RESTRICT;

-- Safely associate already activated legacy partners with their own company account.
UPDATE public.company_applications a
SET applicant_user_id = c.account_user_id
FROM public.companies c
WHERE a.status='ACTIVATED' AND a.company_id=c.id;

CREATE UNIQUE INDEX uq_company_applications_live_applicant
  ON public.company_applications(applicant_user_id)
  WHERE applicant_user_id IS NOT NULL AND status IN ('PENDING','APPROVED','ACTIVATED');

CREATE INDEX idx_company_applications_applicant_history
  ON public.company_applications(applicant_user_id,id DESC);

-- Serialize booking creation with the customer-to-company transition.
-- An already-authorized request waiting on the user row must recheck the role.
CREATE FUNCTION public.assert_booking_customer_role() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_role_code text;
BEGIN
  SELECT r.code INTO v_role_code
    FROM public.users u JOIN public.roles r ON r.id=u.role_id
    WHERE u.id=NEW.user_id AND u.is_active
    FOR SHARE OF u;
  IF v_role_code IS DISTINCT FROM 'CUSTOMER' THEN
    RAISE EXCEPTION 'Booking owner must be an active customer' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_bookings_customer_role
  BEFORE INSERT ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.assert_booking_customer_role();
