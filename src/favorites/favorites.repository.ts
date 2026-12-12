import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class FavoritesRepository {
  constructor(private readonly db: DatabaseService) {}

  async list(userId: number) {
    return (await this.db.query(`SELECT t.id, t.title, t.slug, t.description,
      t.duration_days AS "durationDays", t.travel_style AS "travelStyle",
      c.name AS "companyName", c.slug AS "companySlug", d.name AS "destinationName",
      cat.code AS "categoryCode", image.image_url AS "primaryImageUrl",
      f.created_at AS "favoritedAt", t.status AS "tourStatus", c.status AS "companyStatus",
      availability.min_price AS "minPrice"
      FROM public.favorites f JOIN public.tours t ON t.id=f.tour_id
      JOIN public.companies c ON c.id=t.company_id
      JOIN public.destinations d ON d.id=t.destination_id
      JOIN public.tour_categories cat ON cat.id=t.category_id
      LEFT JOIN LATERAL (SELECT image_url FROM public.tour_images WHERE tour_id=t.id
        ORDER BY is_primary DESC, sort_order, id LIMIT 1) image ON true
      LEFT JOIN LATERAL (SELECT MIN(td.price_per_person) AS min_price FROM public.tour_departures td
        WHERE td.tour_id=t.id AND td.status='SCHEDULED'
        AND td.departure_date > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
        AND td.capacity > COALESCE((SELECT SUM(b.guest_count) FROM public.bookings b
          WHERE b.tour_departure_id=td.id AND b.status IN ('PENDING','CONFIRMED')),0)) availability ON true
      WHERE f.user_id=$1 ORDER BY f.created_at DESC,f.id DESC`, [userId])).rows;
  }

  async status(userId: number, tourId: number) {
    return (await this.db.query('SELECT 1 FROM public.favorites WHERE user_id=$1 AND tour_id=$2', [userId, tourId])).rowCount === 1;
  }

  async add(userId: number, tourId: number) {
    const result = await this.db.query(`INSERT INTO public.favorites(user_id,tour_id)
      SELECT $1,t.id FROM public.tours t JOIN public.companies c ON c.id=t.company_id
      WHERE t.id=$2 AND t.status='PUBLISHED' AND c.status='ACTIVE'
      ON CONFLICT (user_id,tour_id) DO NOTHING RETURNING id`, [userId, tourId]);
    if (result.rowCount === 1) await this.logBehavior(userId, tourId, 'FAVORITE');
    return result.rowCount === 1 || await this.status(userId, tourId);
  }

  async remove(userId: number, tourId: number) {
    const result = await this.db.query('DELETE FROM public.favorites WHERE user_id=$1 AND tour_id=$2 RETURNING id', [userId, tourId]);
    if (result.rowCount === 1) await this.logBehavior(userId, tourId, 'UNFAVORITE');
  }

  async logBehavior(userId: number, tourId: number | null, action: 'VIEW' | 'SEARCH' | 'FAVORITE' | 'UNFAVORITE') {
    try {
      await this.db.query(`INSERT INTO public.behavior_logs(user_id,tour_id,action_type)
        SELECT $1,$2,$3 WHERE $2::integer IS NULL OR EXISTS (
          SELECT 1 FROM public.tours t JOIN public.companies c ON c.id=t.company_id
          WHERE t.id=$2 AND t.status='PUBLISHED' AND c.status='ACTIVE')`, [userId, tourId, action]);
    } catch {
      // Analytics must not prevent the customer action.
    }
  }
}
