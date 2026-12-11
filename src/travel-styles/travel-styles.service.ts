
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';

import {
  CreateTravelStyleDto,
  UpdateTravelStyleDto,
} from './dto/travel-style.dto';

import {
  TravelStylesRepository,
  TravelStyleRecord,
} from './repositories/travel-styles.repository';

@Injectable()
export class TravelStylesService {
  constructor(
    private readonly travelStylesRepository: TravelStylesRepository,
  ) {}

  getAllActive(): Promise<TravelStyleRecord[]> {
    return this.travelStylesRepository.findAllActive();
  }

  getAll(): Promise<TravelStyleRecord[]> {
    return this.travelStylesRepository.findAll();
  }

  async getByCode(
    code: string,
  ): Promise<TravelStyleRecord> {
    this.validateCode(code);

    const result =
      await this.travelStylesRepository.findByCode(code);

    if (!result) {
      throw new NotFoundException(
        'Không tìm thấy phong cách du lịch.',
      );
    }

    return result;
  }

  async createAdmin(
    dto: CreateTravelStyleDto,
  ): Promise<TravelStyleRecord> {
    this.validateCode(dto.code);

    const name = dto.name.trim();

    if (!name) {
      throw new BadRequestException(
        'Tên phong cách không được để trống.',
      );
    }

    try {
      return await this.travelStylesRepository.create({
        code: dto.code,
        name,
        description: dto.description?.trim() || null,
        isActive: dto.isActive ?? true,
      });
    } catch (error) {
      return this.handleDatabaseError(error);
    }
  }

  async updateAdmin(
    code: string,
    dto: UpdateTravelStyleDto,
  ): Promise<TravelStyleRecord> {
    this.validateCode(code);

    if (
      dto.name === undefined &&
      dto.description === undefined &&
      dto.isActive === undefined
    ) {
      throw new BadRequestException(
        'Không có thông tin cần cập nhật.',
      );
    }

    const name = dto.name?.trim();

    if (name !== undefined && !name) {
      throw new BadRequestException(
        'Tên phong cách không được để trống.',
      );
    }

    try {
      const result =
        await this.travelStylesRepository.update(code, {
          name,
          description:
            dto.description === undefined
              ? undefined
              : dto.description?.trim() || null,
          isActive: dto.isActive,
        });

      if (!result) {
        throw new NotFoundException(
          'Không tìm thấy phong cách du lịch.',
        );
      }

      return result;
    } catch (error) {
      return this.handleDatabaseError(error);
    }
  }

  async removeAdmin(code: string) {
    this.validateCode(code);

    try {
      const deleted =
        await this.travelStylesRepository.deleteUnused(code);

      if (!deleted) {
        throw new NotFoundException(
          'Không tìm thấy phong cách du lịch.',
        );
      }

      return {
        message: 'Đã xóa phong cách du lịch thành công.',
      };
    } catch (error) {
      return this.handleDatabaseError(error);
    }
  }

  private validateCode(code: string): void {
    if (
      typeof code !== 'string' ||
      code.length > 30 ||
      !/^[A-Z][A-Z0-9_]*$/.test(code)
    ) {
      throw new BadRequestException(
        'Mã phong cách du lịch không hợp lệ.',
      );
    }
  }

  private handleDatabaseError(error: unknown): never {
    const pgError = error as {
      code?: string;
    } | null;

    if (pgError?.code === '23505') {
      throw new ConflictException(
        'Mã phong cách du lịch đã tồn tại.',
      );
    }

    if (
      pgError?.code === '23503' ||
      pgError?.code === '23001'
    ) {
      throw new ConflictException(
        'Không thể xóa phong cách đang được sử dụng.',
      );
    }

    if (
      pgError?.code === '23514' ||
      pgError?.code === '23502' ||
      pgError?.code === '22001'
    ) {
      throw new BadRequestException(
        'Dữ liệu phong cách du lịch không hợp lệ.',
      );
    }

    throw error;
  }
}
