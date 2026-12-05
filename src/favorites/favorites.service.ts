import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { FavoritesRepository } from './favorites.repository';

@Injectable()
export class FavoritesService {
  constructor(private readonly repository: FavoritesRepository) {}
  private validate(tourId: number) { if (!Number.isSafeInteger(tourId) || tourId <= 0) throw new BadRequestException('Mã tour không hợp lệ.'); }
  list(userId: number) { return this.repository.list(userId); }
  async status(userId: number, tourId: number) { this.validate(tourId); return { favorite: await this.repository.status(userId, tourId) }; }
  async add(userId: number, tourId: number) {
    this.validate(tourId);
    if (!await this.repository.add(userId, tourId)) throw new NotFoundException('Tour không khả dụng.');
    return { favorite: true };
  }
  async remove(userId: number, tourId: number) {
    this.validate(tourId);
    await this.repository.remove(userId, tourId);
    return { favorite: false };
  }
}
