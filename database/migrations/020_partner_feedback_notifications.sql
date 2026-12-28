-- Keep migrations 017–019 and their checksums unchanged.
-- Extend the existing notification types; all historical types remain permitted.
ALTER TABLE public.notifications DROP CONSTRAINT notifications_event_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_event_type_check
  CHECK (event_type IN ('LOGIN_SUCCESS','FAVORITE_ADDED','FAVORITE_REMOVED',
    'FAVORITE_TOUR_UPDATED','DEPARTURE_CREATED','DEPARTURE_UPDATED',
    'DEPARTURE_REMINDER','BOOKING_CREATED','BOOKING_CONFIRMED',
    'BOOKING_CANCELLED','BOOKING_COMPLETED','PAYMENT_SUCCESS',
    'PAYMENT_FAILED','PAYMENT_CANCELLED','PARTNER_NEED_INFO',
    'PARTNER_APPROVED','PARTNER_REJECTED','PARTNER_INVITATION_RESENT'));

-- Use the application's bound account, not the email recipient or reviewing admin.
-- A unique event key deduplicates migration backfill and future inserts.
CREATE FUNCTION public.sts_notify_partner_feedback(p_event_id BIGINT)
RETURNS void LANGUAGE sql SET search_path=pg_catalog,public AS $$
  INSERT INTO public.notifications(user_id,event_type,title,message,href,event_key,created_at)
  SELECT a.applicant_user_id,
    CASE e.action WHEN 'NEED_INFO' THEN 'PARTNER_NEED_INFO'
      WHEN 'APPROVED' THEN 'PARTNER_APPROVED'
      WHEN 'REJECTED' THEN 'PARTNER_REJECTED'
      WHEN 'RESEND' THEN 'PARTNER_INVITATION_RESENT' END,
    CASE e.action WHEN 'NEED_INFO' THEN 'Hồ sơ hợp tác cần bổ sung thông tin'
      WHEN 'APPROVED' THEN 'Hồ sơ hợp tác đã được chấp thuận'
      WHEN 'REJECTED' THEN 'Hồ sơ hợp tác chưa được chấp thuận'
      WHEN 'RESEND' THEN 'Đã gửi lại lời mời kích hoạt' END,
    CASE e.action WHEN 'NEED_INFO' THEN 'Vui lòng xem phản hồi từ STS, cập nhật thông tin và gửi lại hồ sơ.'
      WHEN 'APPROVED' THEN 'Vui lòng xem kết quả xét duyệt và kiểm tra email để kích hoạt tài khoản doanh nghiệp.'
      WHEN 'REJECTED' THEN 'Vui lòng xem phản hồi từ STS để biết lý do.'
      WHEN 'RESEND' THEN 'Vui lòng kiểm tra email để sử dụng liên kết kích hoạt mới nhất.' END,
    '/partners','partner-review:' || e.id,e.created_at
  FROM public.company_application_events e
  JOIN public.company_applications a ON a.id=e.application_id
  JOIN public.users u ON u.id=a.applicant_user_id AND u.is_active
  JOIN public.roles r ON r.id=u.role_id AND r.code='CUSTOMER'
  WHERE e.id=p_event_id AND e.action IN ('NEED_INFO','APPROVED','REJECTED','RESEND')
  ON CONFLICT (user_id,event_key) DO NOTHING;
$$;

CREATE FUNCTION public.sts_partner_feedback_event()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.sts_notify_partner_feedback(NEW.id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_notifications_partner_feedback
AFTER INSERT ON public.company_application_events
FOR EACH ROW WHEN (NEW.action IN ('NEED_INFO','APPROVED','REJECTED','RESEND'))
EXECUTE FUNCTION public.sts_partner_feedback_event();

-- Backfill only the latest applicable decision for each current, linked application.
-- Do not revive feedback for superseded applications or already activated companies.
SELECT public.sts_notify_partner_feedback(current_feedback.id)
FROM (
  SELECT DISTINCT ON (a.applicant_user_id) e.id
  FROM public.company_applications a
  JOIN public.company_application_events e ON e.application_id=a.id
  WHERE a.applicant_user_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.company_applications newer
      WHERE newer.applicant_user_id=a.applicant_user_id AND newer.id>a.id
    )
    AND ((a.status='NEED_INFO' AND e.action='NEED_INFO')
      OR (a.status='REJECTED' AND e.action='REJECTED')
      OR (a.status='APPROVED' AND e.action IN ('APPROVED','RESEND')))
  ORDER BY a.applicant_user_id,e.id DESC
) current_feedback;
