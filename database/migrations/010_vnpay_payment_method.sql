-- Add VNPay without changing existing SIMULATED payment records.
ALTER TABLE public.payments
DROP CONSTRAINT ck_payments_method;

ALTER TABLE public.payments
ADD CONSTRAINT ck_payments_method
CHECK (payment_method IN ('SIMULATED', 'VNPAY'));

COMMENT ON COLUMN public.payments.payment_method IS
'Payment provider used by the attempt: legacy SIMULATED or VNPAY.';
