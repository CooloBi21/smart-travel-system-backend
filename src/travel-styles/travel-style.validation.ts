import { BadRequestException } from '@nestjs/common';
import { PoolClient } from 'pg';

export async function requireActiveTravelStyle(
  client: PoolClient,
  code: string,
): Promise<void> {
  const result = await client.query<{ code: string }>(
    `
      SELECT code
      FROM public.travel_styles
      WHERE code = $1
        AND is_active = TRUE
      FOR SHARE
    `,
    [code],
  );

  if (!result.rows[0]) {
    throw new BadRequestException(
      'Phong cách du lịch không tồn tại hoặc đã ngừng hoạt động.',
    );
  }
}