CREATE TABLE public.notifications (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    event_type VARCHAR(50) NOT NULL,
    title TEXT NOT NULL CHECK (btrim(title) <> ''),
    message TEXT NOT NULL CHECK (btrim(message) <> ''),
    href TEXT NOT NULL CHECK (href ~ '^/[^/]'),
    event_key TEXT NOT NULL CHECK (btrim(event_key) <> ''),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at TIMESTAMPTZ,
    UNIQUE (user_id, event_key),
    CHECK (event_type IN ('LOGIN_SUCCESS','FAVORITE_ADDED','FAVORITE_REMOVED',
      'FAVORITE_TOUR_UPDATED','DEPARTURE_CREATED','DEPARTURE_UPDATED',
      'DEPARTURE_REMINDER','BOOKING_CREATED','BOOKING_CONFIRMED',
      'BOOKING_CANCELLED','BOOKING_COMPLETED','PAYMENT_SUCCESS',
      'PAYMENT_FAILED','PAYMENT_CANCELLED'))
);
CREATE INDEX idx_notifications_user_history ON public.notifications(user_id, created_at DESC, id DESC);
CREATE INDEX idx_notifications_user_unread ON public.notifications(user_id) WHERE read_at IS NULL;

-- Historical events use only persisted evidence and start as read.
INSERT INTO public.notifications(user_id,event_type,title,message,href,event_key,created_at,read_at)
SELECT b.user_id, e.kind, e.title, 'Đơn đặt tour #' || b.id || ': ' || COALESCE(b.tour_title_snapshot,t.title),
       '/my-bookings', 'booking:' || b.id || ':' || e.kind, e.at, now()
FROM public.bookings b JOIN public.tour_departures d ON d.id=b.tour_departure_id
JOIN public.tours t ON t.id=d.tour_id
JOIN public.users u ON u.id=b.user_id JOIN public.roles r ON r.id=u.role_id AND r.code='CUSTOMER'
CROSS JOIN LATERAL (VALUES
 ('BOOKING_CREATED','Đã tạo đơn đặt tour',b.created_at),
 ('BOOKING_CONFIRMED','Đặt tour đã được xác nhận',b.confirmed_at),
 ('BOOKING_CANCELLED','Đơn đặt tour đã hủy',b.cancelled_at),
 ('BOOKING_COMPLETED','Chuyến đi đã hoàn thành',b.completed_at)
) e(kind,title,at)
WHERE e.at IS NOT NULL AND e.at<=now();

INSERT INTO public.notifications(user_id,event_type,title,message,href,event_key,created_at,read_at)
SELECT b.user_id,'PAYMENT_SUCCESS','Thanh toán thành công',
       'Thanh toán cho đơn #' || b.id || ' đã thành công (' ||
         CASE p.payment_method WHEN 'SIMULATED' THEN 'thanh toán mô phỏng' ELSE 'VNPay Sandbox' END || ').',
       '/my-bookings','payment:' || p.id || ':PAYMENT_SUCCESS',p.paid_at,now()
FROM public.payments p JOIN public.bookings b ON b.id=p.booking_id
JOIN public.users u ON u.id=b.user_id JOIN public.roles r ON r.id=u.role_id AND r.code='CUSTOMER'
WHERE p.status='SUCCESS' AND p.paid_at IS NOT NULL AND p.paid_at<=now();

INSERT INTO public.notifications(user_id,event_type,title,message,href,event_key,created_at,read_at)
SELECT l.user_id,CASE l.action_type WHEN 'FAVORITE' THEN 'FAVORITE_ADDED' ELSE 'FAVORITE_REMOVED' END,
       CASE l.action_type WHEN 'FAVORITE' THEN 'Đã thêm tour yêu thích' ELSE 'Đã bỏ yêu thích tour' END,
       t.title,'/favorites','behavior:' || l.id,l.created_at,now()
FROM public.behavior_logs l JOIN public.tours t ON t.id=l.tour_id
JOIN public.users u ON u.id=l.user_id JOIN public.roles r ON r.id=u.role_id AND r.code='CUSTOMER'
WHERE l.action_type IN ('FAVORITE','UNFAVORITE') AND l.created_at<=now();

INSERT INTO public.notifications(user_id,event_type,title,message,href,event_key,created_at,read_at)
SELECT f.user_id,'FAVORITE_ADDED','Đã thêm tour yêu thích',t.title,'/favorites',
       'favorite:' || f.id || ':added',f.created_at,now()
FROM public.favorites f JOIN public.tours t ON t.id=f.tour_id
JOIN public.users u ON u.id=f.user_id JOIN public.roles r ON r.id=u.role_id AND r.code='CUSTOMER'
WHERE f.created_at<=now() AND NOT EXISTS (
  SELECT 1 FROM public.behavior_logs l WHERE l.user_id=f.user_id AND l.tour_id=f.tour_id
  AND l.action_type='FAVORITE' AND l.created_at>=f.created_at AND l.created_at<=now());

CREATE FUNCTION public.sts_notify_customer(p_user INTEGER,p_type TEXT,p_title TEXT,p_message TEXT,p_href TEXT,p_key TEXT)
RETURNS void LANGUAGE sql SET search_path=pg_catalog,public AS $$
  INSERT INTO public.notifications(user_id,event_type,title,message,href,event_key)
  SELECT u.id,p_type,p_title,p_message,p_href,p_key FROM public.users u
  JOIN public.roles r ON r.id=u.role_id WHERE u.id=p_user AND r.code='CUSTOMER'
  ON CONFLICT(user_id,event_key) DO NOTHING;
$$;

CREATE FUNCTION public.sts_notification_event() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  v_type TEXT; v_title TEXT; v_key TEXT; v_user INTEGER; v_tour INTEGER;
  v_message TEXT; v_href TEXT; v_title_tour TEXT;
BEGIN
  IF TG_TABLE_NAME='favorites' THEN
    IF TG_OP='INSERT' THEN
      v_type:='FAVORITE_ADDED'; v_title:='Đã thêm tour yêu thích';
      v_user:=NEW.user_id; v_tour:=NEW.tour_id; v_key:='favorite:' || NEW.id || ':added';
    ELSE
      v_type:='FAVORITE_REMOVED'; v_title:='Đã bỏ yêu thích tour';
      v_user:=OLD.user_id; v_tour:=OLD.tour_id; v_key:='favorite:' || OLD.id || ':removed';
    END IF;
    SELECT title INTO v_message FROM public.tours WHERE id=v_tour;
    PERFORM public.sts_notify_customer(v_user,v_type,v_title,COALESCE(v_message,'Tour yêu thích'),'/favorites',v_key);
  ELSIF TG_TABLE_NAME='bookings' THEN
    IF TG_OP='INSERT' THEN
      PERFORM public.sts_notify_customer(NEW.user_id,'BOOKING_CREATED','Đã tạo đơn đặt tour',
        'Đơn đặt tour #' || NEW.id || ' đã được tạo.','/my-bookings','booking:' || NEW.id || ':BOOKING_CREATED');
    ELSIF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NULL;
    END IF;
    IF NEW.status<>'PENDING' THEN
      v_type:='BOOKING_' || NEW.status;
      v_title:=CASE NEW.status WHEN 'CONFIRMED' THEN 'Đặt tour đã được xác nhận'
        WHEN 'CANCELLED' THEN 'Đơn đặt tour đã hủy' ELSE 'Chuyến đi đã hoàn thành' END;
      PERFORM public.sts_notify_customer(NEW.user_id,v_type,v_title,
        'Đơn đặt tour #' || NEW.id || CASE WHEN NEW.status='COMPLETED' THEN ': bạn có thể gửi đánh giá.' ELSE '.' END,
        '/my-bookings','booking:' || NEW.id || ':' || v_type);
    END IF;
  ELSIF TG_TABLE_NAME='payments' THEN
    IF TG_OP='UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NULL; END IF;
    IF NEW.status='PENDING' THEN RETURN NULL; END IF;
    SELECT user_id INTO v_user FROM public.bookings WHERE id=NEW.booking_id;
    v_type:='PAYMENT_' || NEW.status;
    v_title:=CASE NEW.status WHEN 'SUCCESS' THEN 'Thanh toán thành công'
      WHEN 'FAILED' THEN 'Thanh toán chưa thành công' ELSE 'Thanh toán đã hủy' END;
    PERFORM public.sts_notify_customer(v_user,v_type,v_title,
      'Thanh toán cho đơn #' || NEW.booking_id || ' (' ||
        CASE NEW.payment_method WHEN 'SIMULATED' THEN 'thanh toán mô phỏng' ELSE 'VNPay Sandbox' END || ').',
      '/my-bookings','payment:' || NEW.id || ':' || v_type);
  ELSIF TG_TABLE_NAME='tours' THEN
    IF ROW(NEW.title,NEW.description,NEW.destination_id,NEW.category_id,NEW.duration_days,
      NEW.travel_style,NEW.cancellation_policy,NEW.status,NEW.slug) IS NOT DISTINCT FROM
      ROW(OLD.title,OLD.description,OLD.destination_id,OLD.category_id,OLD.duration_days,
      OLD.travel_style,OLD.cancellation_policy,OLD.status,OLD.slug) THEN RETURN NULL; END IF;
    v_tour:=NEW.id; v_type:='FAVORITE_TOUR_UPDATED'; v_title:='Tour yêu thích có cập nhật';
    v_message:=NEW.title || ': thông tin tour vừa được cập nhật.';
    v_key:='tour:' || NEW.id || ':' || txid_current() || ':' || md5(to_jsonb(NEW)::text);
  ELSIF TG_TABLE_NAME='tour_departures' THEN
    IF TG_OP='UPDATE' AND ROW(NEW.departure_date,NEW.price_per_person,NEW.capacity,NEW.status)
      IS NOT DISTINCT FROM ROW(OLD.departure_date,OLD.price_per_person,OLD.capacity,OLD.status) THEN RETURN NULL; END IF;
    v_tour:=NEW.tour_id;
    SELECT title INTO v_title_tour FROM public.tours WHERE id=v_tour;
    v_type:=CASE WHEN TG_OP='INSERT' THEN 'DEPARTURE_CREATED' ELSE 'DEPARTURE_UPDATED' END;
    v_title:=CASE WHEN TG_OP='INSERT' THEN 'Tour có lịch khởi hành mới'
      WHEN NEW.status='CANCELLED' THEN 'Lịch khởi hành đã hủy' ELSE 'Lịch khởi hành có thay đổi' END;
    v_message:=v_title_tour || ' · ' || to_char(NEW.departure_date,'DD/MM/YYYY') ||
      CASE WHEN TG_OP='INSERT' THEN '.' ELSE ': vui lòng kiểm tra thông tin mới.' END;
    v_key:='departure:' || NEW.id || ':' || TG_OP || ':' || txid_current() || ':' || md5(to_jsonb(NEW)::text);
  END IF;
  IF v_tour IS NOT NULL AND TG_TABLE_NAME IN ('tours','tour_departures') THEN
    SELECT CASE WHEN t.status='PUBLISHED' AND c.status='ACTIVE'
      THEN '/tours/' || c.slug || '/' || t.slug ELSE '/favorites' END INTO v_href
    FROM public.tours t JOIN public.companies c ON c.id=t.company_id WHERE t.id=v_tour;
    FOR v_user IN
      SELECT f.user_id FROM public.favorites f WHERE f.tour_id=v_tour
      UNION
      SELECT b.user_id FROM public.bookings b WHERE TG_TABLE_NAME='tour_departures'
        AND b.tour_departure_id=NEW.id AND b.status IN ('PENDING','CONFIRMED')
    LOOP
      PERFORM public.sts_notify_customer(v_user,v_type,v_title,v_message,
        CASE WHEN EXISTS(SELECT 1 FROM public.bookings b WHERE b.user_id=v_user
          AND b.tour_departure_id=NEW.id AND b.status IN ('PENDING','CONFIRMED'))
          AND TG_TABLE_NAME='tour_departures' THEN '/my-bookings' ELSE v_href END,v_key);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_notifications_favorites AFTER INSERT OR DELETE ON public.favorites
FOR EACH ROW EXECUTE FUNCTION public.sts_notification_event();
CREATE TRIGGER trg_notifications_bookings AFTER INSERT OR UPDATE OF status ON public.bookings
FOR EACH ROW EXECUTE FUNCTION public.sts_notification_event();
CREATE TRIGGER trg_notifications_payments AFTER INSERT OR UPDATE OF status ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.sts_notification_event();
CREATE TRIGGER trg_notifications_tours AFTER UPDATE ON public.tours
FOR EACH ROW EXECUTE FUNCTION public.sts_notification_event();
CREATE TRIGGER trg_notifications_departures AFTER INSERT OR UPDATE ON public.tour_departures
FOR EACH ROW EXECUTE FUNCTION public.sts_notification_event();
