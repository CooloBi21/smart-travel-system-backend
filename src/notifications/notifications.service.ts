import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class NotificationsService {
  constructor(private readonly db: DatabaseService) {}

  async list(userId: number, page = '1') {
    if (!/^[1-9]\d*$/.test(page) || !Number.isSafeInteger(Number(page)) || Number(page) > 1000000) {
      throw new BadRequestException('Invalid notification page.');
    }
    const offset = (Number(page) - 1) * 30;
    // One statement gives the page and counters the same PostgreSQL snapshot.
    const result = await this.db.query(`SELECT
      (SELECT count(*)::int FROM public.notifications WHERE user_id=$1) AS total,
      (SELECT count(*)::int FROM public.notifications WHERE user_id=$1 AND read_at IS NULL) AS "unreadCount",
      COALESCE((SELECT jsonb_agg(to_jsonb(n) ORDER BY n."createdAt" DESC,n.id DESC) FROM (
        SELECT id,event_type AS "eventType",title,message,href,created_at AS "createdAt",read_at AS "readAt"
        FROM public.notifications WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 30 OFFSET $2
      ) n),'[]'::jsonb) AS items`, [userId, offset]);
    return { ...result.rows[0], page: Number(page), pageSize: 30 };
  }

  async markRead(userId: number, id: number) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new BadRequestException('Invalid notification ID.');
    const result = await this.db.query(`UPDATE public.notifications SET read_at=COALESCE(read_at,now())
      WHERE id=$1 AND user_id=$2 RETURNING id,read_at AS "readAt"`, [id, userId]);
    if (!result.rows[0]) throw new NotFoundException('Notification not found.');
    return result.rows[0];
  }

  async markAllRead(userId: number) {
    const result = await this.db.query(`UPDATE public.notifications SET read_at=now()
      WHERE user_id=$1 AND read_at IS NULL`, [userId]);
    return { updated: result.rowCount };
  }

  async loginSucceeded(userId: number) {
    await this.db.query(`SELECT public.sts_notify_customer($1,'LOGIN_SUCCESS','Đăng nhập thành công',
      'Bạn vừa đăng nhập vào Smart Travel.','/account',$2)`, [userId, `login:${randomUUID()}`]);
  }

  async createDepartureReminders() {
    return this.db.query(`WITH today AS (
      SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day
    ), eligible AS (
      SELECT f.user_id,d.id,d.departure_date,t.title,'/tours/' || c.slug || '/' || t.slug AS href
      FROM public.favorites f JOIN public.tours t ON t.id=f.tour_id AND t.status='PUBLISHED'
      JOIN public.companies c ON c.id=t.company_id AND c.status='ACTIVE'
      JOIN public.tour_departures d ON d.tour_id=t.id AND d.status='SCHEDULED' CROSS JOIN today
      WHERE d.departure_date BETWEEN today.day AND today.day+3 AND d.capacity>COALESCE((
        SELECT sum(b.guest_count) FROM public.bookings b WHERE b.tour_departure_id=d.id
        AND b.status IN ('PENDING','CONFIRMED')),0)
      UNION ALL
      SELECT b.user_id,d.id,COALESCE(b.departure_date_snapshot,d.departure_date),
        COALESCE(b.tour_title_snapshot,t.title),'/my-bookings'
      FROM public.bookings b JOIN public.tour_departures d ON d.id=b.tour_departure_id
      JOIN public.tours t ON t.id=d.tour_id CROSS JOIN today
      WHERE b.status='CONFIRMED' AND d.status IN ('SCHEDULED','CLOSED')
        AND COALESCE(b.departure_date_snapshot,d.departure_date) BETWEEN today.day AND today.day+3
    ), recipients AS (
      SELECT DISTINCT ON (e.user_id,e.id,e.departure_date) e.* FROM eligible e
      JOIN public.users u ON u.id=e.user_id AND u.is_active
      JOIN public.roles r ON r.id=u.role_id AND r.code='CUSTOMER'
      ORDER BY e.user_id,e.id,e.departure_date,(e.href='/my-bookings') DESC
    ) INSERT INTO public.notifications(user_id,event_type,title,message,href,event_key)
      SELECT user_id,'DEPARTURE_REMINDER','Tour sắp khởi hành',
        title || ' khởi hành ngày ' || to_char(departure_date,'DD/MM/YYYY') || '.',href,
        'reminder:' || id || ':' || to_char(departure_date,'YYYY-MM-DD') FROM recipients
      ON CONFLICT(user_id,event_key) DO NOTHING`);
  }
}
