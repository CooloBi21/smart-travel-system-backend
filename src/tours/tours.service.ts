import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CompanyRecord } from '../companies/repositories/companies.repository';
import { CreateTourDto } from './dto/create-tour.dto';
import { UpdateTourDto } from './dto/update-tour.dto';
import { ToursRepository } from './repositories/tours.repository';
import { ReplaceTourItineraryDto } from './dto/replace-tour-itinerary.dto';
import { TourItinerariesRepository } from './repositories/tour-itineraries.repository';
import { ReplaceTourServicesDto } from './dto/replace-tour-services.dto';
import { TourServicesRepository } from './repositories/tour-services.repository';
import { ReplaceTourImagesDto } from './dto/replace-tour-images.dto';
import { TourImagesRepository } from './repositories/tour-images.repository';

@Injectable()
export class ToursService {
  constructor(
    private readonly toursRepository: ToursRepository,
    private readonly tourItinerariesRepository: TourItinerariesRepository,
    private readonly tourServicesRepository: TourServicesRepository,
    private readonly tourImagesRepository: TourImagesRepository,
  ) {}

  async getPublishedTourImages(companySlug: string, tourSlug: string) {
    const images = await this.tourImagesRepository.findPublicByTourSlugs(
      companySlug.trim().toLowerCase(),
      tourSlug.trim().toLowerCase(),
    );
    if (!images) throw new NotFoundException('Không tìm thấy tour công khai.');
    return images;
  }

  async getMyTourImages(company: CompanyRecord, tourId: number) {
    const context = await this.tourImagesRepository.findByTourAndCompany(
      tourId,
      company.id,
    );
    if (!context) {
      throw new NotFoundException('Không tìm thấy tour trong doanh nghiệp này.');
    }
    return {
      images: context.images,
      canEdit: context.status !== 'ARCHIVED',
      editReason: context.status === 'ARCHIVED'
        ? 'Tour đã lưu trữ chỉ cho phép xem hình ảnh.'
        : null,
      tourStatus: context.status,
    };
  }

  async replaceMyTourImages(
    company: CompanyRecord,
    tourId: number,
    dto: ReplaceTourImagesDto,
  ) {
    const images = dto.images.map((image) => ({
      imageUrl: image.imageUrl.trim(),
      altText: image.altText?.trim() || null,
      isPrimary: image.isPrimary,
      sortOrder: image.sortOrder,
    }));
    const urls = images.map((image) => image.imageUrl.toLowerCase());
    const orders = images.map((image) => image.sortOrder);
    if (new Set(urls).size !== urls.length) {
      throw new ConflictException('Mỗi URL hình ảnh chỉ được xuất hiện một lần trong tour.');
    }
    if (new Set(orders).size !== orders.length) {
      throw new ConflictException('Thứ tự của mỗi hình ảnh phải là duy nhất.');
    }
    if (images.length > 0 && images.filter((image) => image.isPrimary).length !== 1) {
      throw new BadRequestException('Danh sách hình ảnh phải có đúng một ảnh chính.');
    }

    const result = await this.tourImagesRepository.replaceByTourAndCompany(
      tourId,
      company.id,
      images,
    );
    if (result.outcome === 'NOT_FOUND') {
      throw new NotFoundException('Không tìm thấy tour trong doanh nghiệp này.');
    }
    if (result.outcome === 'ARCHIVED') {
      throw new ConflictException('Không thể chỉnh sửa hình ảnh của tour đã lưu trữ.');
    }
    if (result.outcome === 'WRITE_CONFLICT') {
      throw new ConflictException('Không thể lưu hình ảnh do trạng thái tour vừa thay đổi.');
    }
    return result.images;
  }

  async getPublishedTourServices(
    companySlug: string,
    tourSlug: string,
  ) {
    try {
      const services =
        await this.tourServicesRepository.findPublicByTourSlugs(
          companySlug,
          tourSlug,
        );

      if (!services) {
        throw new NotFoundException('Không tìm thấy tour công khai.');
      }

      return services;
    } catch (error) {
      this.rethrowServicesSchemaError(error);
    }
  }

  async getMyTourServices(
    company: CompanyRecord,
    tourId: number,
  ) {
    try {
      const context =
        await this.tourServicesRepository.findByTourAndCompany(
          tourId,
          company.id,
        );

      if (!context) {
        throw new NotFoundException(
          'Không tìm thấy tour trong doanh nghiệp này.',
        );
      }

      const canEdit =
        !context.hasBookingHistory &&
        (context.status === 'DRAFT' || context.status === 'PAUSED');
      let editReason: string | null = null;

      if (context.hasBookingHistory) {
        editReason =
          'Không thể thay đổi dịch vụ vì tour đã có lịch sử booking.';
      } else if (context.status === 'PUBLISHED') {
        editReason = 'Hãy tạm dừng tour trước khi chỉnh sửa dịch vụ.';
      } else if (context.status === 'ARCHIVED') {
        editReason = 'Tour đã lưu trữ chỉ cho phép xem dịch vụ.';
      }

      return {
        services: context.services,
        canEdit,
        editReason,
        tourStatus: context.status,
      };
    } catch (error) {
      this.rethrowServicesSchemaError(error);
    }
  }

  async replaceMyTourServices(
    company: CompanyRecord,
    tourId: number,
    dto: ReplaceTourServicesDto,
  ) {
    const orders = dto.services.map((service) => service.displayOrder);
    if (new Set(orders).size !== orders.length) {
      throw new ConflictException(
        'Thứ tự hiển thị của mỗi dịch vụ phải là duy nhất.',
      );
    }

    try {
      const result =
        await this.tourServicesRepository.replaceByTourAndCompany(
          tourId,
          company.id,
          dto.services.map((service) => ({
            name: service.name.trim(),
            description: service.description?.trim() || null,
            category: service.category,
            isIncluded: service.isIncluded,
            displayOrder: service.displayOrder,
          })),
        );

      if (result.outcome === 'NOT_FOUND') {
        throw new NotFoundException(
          'Không tìm thấy tour trong doanh nghiệp này.',
        );
      }
      if (result.outcome === 'INVALID_STATUS') {
        throw new ConflictException(
          result.status === 'PUBLISHED'
            ? 'Hãy tạm dừng tour trước khi chỉnh sửa dịch vụ.'
            : 'Không thể chỉnh sửa dịch vụ của tour đã lưu trữ.',
        );
      }
      if (result.outcome === 'HAS_BOOKING_HISTORY') {
        throw new ConflictException(
          'Không thể thay đổi dịch vụ vì tour đã có lịch sử booking.',
        );
      }
      if (result.outcome === 'WRITE_CONFLICT') {
        throw new ConflictException(
          'Dịch vụ không thể lưu do trạng thái tour vừa thay đổi.',
        );
      }

      return result.services;
    } catch (error) {
      this.rethrowServicesSchemaError(error);
    }
  }

  private rethrowServicesSchemaError(error: unknown): never {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === '42P01'
    ) {
      throw new ServiceUnavailableException(
        'Tour Services chưa được kích hoạt trên cơ sở dữ liệu.',
      );
    }

    throw error;
  }

  async getPublishedTourItinerary(
    companySlug: string,
    tourSlug: string,
  ) {
    const itinerary =
      await this.tourItinerariesRepository.findPublicByTourSlugs(
        companySlug,
        tourSlug,
      );

    if (!itinerary) {
      throw new NotFoundException('Không tìm thấy tour công khai.');
    }

    return itinerary;
  }

  async getMyTourItinerary(
    company: CompanyRecord,
    tourId: number,
  ) {
    const itinerary =
      await this.tourItinerariesRepository.findByTourAndCompany(
        tourId,
        company.id,
      );

    if (!itinerary) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    const canEdit =
      !itinerary.hasBookingHistory &&
      (itinerary.status === 'DRAFT' || itinerary.status === 'PAUSED');

    let editReason: string | null = null;
    if (itinerary.hasBookingHistory) {
      editReason =
        'Không thể thay đổi lịch trình vì tour đã có lịch sử booking.';
    } else if (itinerary.status === 'PUBLISHED') {
      editReason = 'Hãy tạm dừng tour trước khi chỉnh sửa lịch trình.';
    } else if (itinerary.status === 'ARCHIVED') {
      editReason = 'Tour đã lưu trữ chỉ cho phép xem lịch trình.';
    }

    return {
      days: itinerary.itinerary,
      canEdit,
      editReason,
      tourStatus: itinerary.status,
      durationDays: itinerary.durationDays,
    };
  }

  async replaceMyTourItinerary(
    company: CompanyRecord,
    tourId: number,
    dto: ReplaceTourItineraryDto,
  ) {
    const dayNumbers = dto.days.map((day) => day.dayNumber);

    if (new Set(dayNumbers).size !== dayNumbers.length) {
      throw new ConflictException(
        'Mỗi ngày trong lịch trình chỉ được xuất hiện một lần.',
      );
    }

    const result =
      await this.tourItinerariesRepository.replaceByTourAndCompany(
        tourId,
        company.id,
        dto.days.map((day) => ({
          dayNumber: day.dayNumber,
          title: day.title.trim(),
          description: day.description.trim(),
        })),
      );

    if (result.outcome === 'NOT_FOUND') {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    if (result.outcome === 'INVALID_STATUS') {
      throw new ConflictException(
        result.status === 'PUBLISHED'
          ? 'Hãy tạm dừng tour trước khi chỉnh sửa lịch trình.'
          : 'Không thể chỉnh sửa lịch trình của tour đã lưu trữ.',
      );
    }

    if (result.outcome === 'DAY_OUT_OF_RANGE') {
      throw new BadRequestException(
        `Ngày trong lịch trình không được vượt quá thời lượng ${result.durationDays} ngày của tour.`,
      );
    }

    if (result.outcome === 'HAS_BOOKING_HISTORY') {
      throw new ConflictException(
        'Không thể thay đổi lịch trình vì tour đã có lịch sử booking.',
      );
    }

    if (result.outcome === 'WRITE_CONFLICT') {
      throw new ConflictException(
        'Lịch trình không thể lưu do trạng thái tour vừa thay đổi.',
      );
    }

    return result.itinerary;
  }

  async createTour(
    company: CompanyRecord,
    dto: CreateTourDto,
  ) {
    const destinationIsActive =
      await this.toursRepository.isActiveDestination(
        dto.destinationId,
      );

    if (!destinationIsActive) {
      throw new BadRequestException(
        'Điểm đến không tồn tại hoặc chưa hoạt động.',
      );
    }

    const categoryIsActive =
      await this.toursRepository.isActiveCategory(
        dto.categoryId,
      );

    if (!categoryIsActive) {
      throw new BadRequestException(
        'Danh mục tour không tồn tại hoặc chưa hoạt động.',
      );
    }

    const slug = dto.slug.trim().toLowerCase();

    const existingTour =
      await this.toursRepository.findByCompanyAndSlug(
        company.id,
        slug,
      );

    if (existingTour) {
      throw new ConflictException(
        'Slug tour đã được sử dụng trong doanh nghiệp này.',
      );
    }

    try {
      return await this.toursRepository.create({
        companyId: company.id,
        destinationId: dto.destinationId,
        categoryId: dto.categoryId,
        title: dto.title.trim(),
        slug,
        description:
          dto.description?.trim() || null,
        durationDays: dto.durationDays,
        travelStyle: dto.travelStyle,
        cancellationPolicy:
          dto.cancellationPolicy?.trim() || null,
      });
    } catch (error) {
      if (this.isCompanySlugViolation(error)) {
        throw new ConflictException(
          'Slug tour đã được sử dụng trong doanh nghiệp này.',
        );
      }

      throw error;
    }
  }

  async getMyTours(
    company: CompanyRecord,
  ) {
    return this.toursRepository.findAllByCompanyId(
      company.id,
    );
  }

  async getMyTourById(
    company: CompanyRecord,
    tourId: number,
  ) {
    const tour =
      await this.toursRepository.findByIdAndCompanyId(
        tourId,
        company.id,
      );

    if (!tour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    return tour;
  }

  async updateMyTour(
    company: CompanyRecord,
    tourId: number,
    dto: UpdateTourDto,
  ) {
    const currentTour =
      await this.toursRepository.findByIdAndCompanyId(
        tourId,
        company.id,
      );

    if (!currentTour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    const destinationId =
      dto.destinationId ?? currentTour.destinationId;

    const categoryId =
      dto.categoryId ?? currentTour.categoryId;

    const destinationIsActive =
      await this.toursRepository.isActiveDestination(
        destinationId,
      );

    if (!destinationIsActive) {
      throw new BadRequestException(
        'Điểm đến không tồn tại hoặc chưa hoạt động.',
      );
    }

    const categoryIsActive =
      await this.toursRepository.isActiveCategory(
        categoryId,
      );

    if (!categoryIsActive) {
      throw new BadRequestException(
        'Danh mục tour không tồn tại hoặc chưa hoạt động.',
      );
    }

    const slug =
      dto.slug !== undefined
        ? dto.slug.trim().toLowerCase()
        : currentTour.slug;

    const existingTour =
      await this.toursRepository.findByCompanyAndSlug(
        company.id,
        slug,
      );

    if (
      existingTour &&
      existingTour.id !== currentTour.id
    ) {
      throw new ConflictException(
        'Slug tour đã được sử dụng trong doanh nghiệp này.',
      );
    }

    try {
      const requestedDurationDays =
        dto.durationDays ?? currentTour.durationDays;
      const updatedTour =
        await this.toursRepository.updateByIdAndCompanyId(
          currentTour.id,
          company.id,
          {
            destinationId,
            categoryId,
            title:
              dto.title !== undefined
                ? dto.title.trim()
                : currentTour.title,
            slug,
            description:
              dto.description !== undefined
                ? dto.description?.trim() || null
                : currentTour.description,
            durationDays:
              requestedDurationDays,
            travelStyle:
              dto.travelStyle ??
              currentTour.travelStyle,
            cancellationPolicy:
              dto.cancellationPolicy !== undefined
                ? dto.cancellationPolicy?.trim() || null
                : currentTour.cancellationPolicy,
          },
        );

      if (!updatedTour) {
        const latestTour =
          await this.toursRepository.findByIdAndCompanyId(
            tourId,
            company.id,
          );

        if (
          latestTour &&
          requestedDurationDays !== latestTour.durationDays
        ) {
          throw new ConflictException(
            'Không thể thay đổi thời lượng của tour đã có lịch sử booking cho đến khi dữ liệu snapshot được hỗ trợ.',
          );
        }

        throw new NotFoundException(
          'Không tìm thấy tour trong doanh nghiệp này.',
        );
      }

      return updatedTour;
    } catch (error) {
      if (this.isCompanySlugViolation(error)) {
        throw new ConflictException(
          'Slug tour đã được sử dụng trong doanh nghiệp này.',
        );
      }

      throw error;
    }
  }

  async publishMyTour(
    company: CompanyRecord,
    tourId: number,
  ) {
    const tour =
      await this.toursRepository.findByIdAndCompanyId(
        tourId,
        company.id,
      );

    if (!tour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    if (
      tour.status !== 'DRAFT' &&
      tour.status !== 'PAUSED'
    ) {
      throw new BadRequestException(
        'Chỉ tour DRAFT hoặc PAUSED mới được publish.',
      );
    }

    const [destinationIsActive, categoryIsActive] =
      await Promise.all([
        this.toursRepository.isActiveDestination(
          tour.destinationId,
        ),
        this.toursRepository.isActiveCategory(
          tour.categoryId,
        ),
      ]);

    if (!destinationIsActive || !categoryIsActive) {
      throw new ConflictException(
        'Tour cannot be published because its destination or category is inactive.',
      );
    }

    const updatedTour =
      await this.toursRepository.updateStatusByIdAndCompanyId(
        tour.id,
        company.id,
        'PUBLISHED',
        tour.status,
      );

    if (!updatedTour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    return updatedTour;
  }

  async pauseMyTour(
    company: CompanyRecord,
    tourId: number,
  ) {
    const tour =
      await this.toursRepository.findByIdAndCompanyId(
        tourId,
        company.id,
      );

    if (!tour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    if (tour.status !== 'PUBLISHED') {
      throw new BadRequestException(
        'Chỉ tour PUBLISHED mới được pause.',
      );
    }

    const updatedTour =
      await this.toursRepository.updateStatusByIdAndCompanyId(
        tour.id,
        company.id,
        'PAUSED',
        tour.status,
      );

    if (!updatedTour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    return updatedTour;
  }

  async archiveMyTour(
    company: CompanyRecord,
    tourId: number,
  ) {
    const tour =
      await this.toursRepository.findByIdAndCompanyId(
        tourId,
        company.id,
      );

    if (!tour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    if (
      tour.status !== 'DRAFT' &&
      tour.status !== 'PAUSED'
    ) {
      throw new BadRequestException(
        'Chỉ tour DRAFT hoặc PAUSED mới được archive.',
      );
    }

    const updatedTour =
      await this.toursRepository.updateStatusByIdAndCompanyId(
        tour.id,
        company.id,
        'ARCHIVED',
        tour.status,
      );

    if (!updatedTour) {
      throw new NotFoundException(
        'Không tìm thấy tour trong doanh nghiệp này.',
      );
    }

    return updatedTour;
  }

  async getPublishedTours() {
    return this.toursRepository.findAllPublished();
  }

  async getPublishedTour(
    companySlug: string,
    tourSlug: string,
  ) {
    const tour =
      await this.toursRepository.findPublishedByCompanyAndSlug(
        companySlug.trim().toLowerCase(),
        tourSlug.trim().toLowerCase(),
      );

    if (!tour) {
      throw new NotFoundException(
        'Không tìm thấy tour đang được công khai.',
      );
    }

    return tour;
  }

  private isCompanySlugViolation(
    error: unknown,
  ): boolean {
    if (
      typeof error !== 'object' ||
      error === null
    ) {
      return false;
    }

    const postgresError = error as {
      code?: unknown;
      constraint?: unknown;
    };

    return (
      postgresError.code === '23505' &&
      postgresError.constraint ===
        'uq_tours_company_slug'
    );
  }
}
