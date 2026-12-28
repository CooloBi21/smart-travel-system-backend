import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateCustomerProfileDto } from './dto/update-customer-profile.dto';
import { AuthenticatedUser } from './interfaces/auth-user.interface';
import { JwtPayload } from './interfaces/auth-user.interface';
import { EmailNotificationsService } from '../email-notifications/email-notifications.service';
import { DatabaseService } from '../database/database.service';
import { PoolClient } from 'pg';
import { NotificationsService } from '../notifications/notifications.service';
import {
  AuthUserRecord,
  UsersRepository,
} from './repositories/users.repository';

@Injectable()
export class AuthService {
  private static readonly PASSWORD_ROUNDS = 12;

  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly jwtService: JwtService,
    private readonly platformSettingsService: PlatformSettingsService,
    @Optional()
    private readonly emailNotificationsService?: EmailNotificationsService,
    @Optional()
    private readonly databaseService?: DatabaseService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  async register(dto: RegisterDto) {
    const settings =
      await this.platformSettingsService.getSettings();

    if (!settings.allowCustomerRegistration) {
      throw new ForbiddenException(
        'Hệ thống đang tạm ngừng tiếp nhận đăng ký tài khoản khách hàng mới.',
      );
    }

    const email = dto.email.trim().toLowerCase();
    const fullName = dto.fullName.trim();
    const phone = dto.phone?.trim() || null;

    if (fullName.length < 2) {
      throw new BadRequestException(
        'Full name must contain at least 2 characters.',
      );
    }

    const existingUser =
      await this.usersRepository.findByEmail(email);

    if (existingUser) {
      throw new ConflictException(
        'Email này đã được sử dụng.',
      );
    }

    const passwordHash = await bcrypt.hash(
      dto.password,
      AuthService.PASSWORD_ROUNDS,
    );

    let user: AuthUserRecord;

    try {
      if (!this.databaseService) throw new Error('Registration transaction is unavailable.');
      user = await this.databaseService.withTransaction(async (client: PoolClient) => {
        const created = await this.usersRepository.createCustomer({
          email,
          passwordHash,
          fullName,
          phone,
        }, client);
        await this.emailNotificationsService?.enqueueWelcome(client, {
          userId: created.id,
          email: created.email,
          fullName: created.fullName,
        });
        return created;
      });
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ConflictException(
          'Email này đã được sử dụng.',
        );
      }

      throw error;
    }

    const accessToken = await this.createAccessToken(user);

    return {
      accessToken,
      user: this.toPublicUser(user),
    };
  }

  async login(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();

    const user =
      await this.usersRepository.findByEmail(email);

    if (!user) {
      throw new UnauthorizedException(
        'Email hoặc mật khẩu không chính xác.',
      );
    }

    const passwordMatches = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );

    if (!passwordMatches) {
      throw new UnauthorizedException(
        'Email hoặc mật khẩu không chính xác.',
      );
    }

    if (!user.isActive) {
      throw new ForbiddenException(
        'Tài khoản hiện không hoạt động.',
      );
    }

    if (dto.portal && dto.portal !== user.roleCode) {
      throw new ForbiddenException('Tài khoản không thuộc Portal đã chọn.');
    }

    const accessToken = await this.createAccessToken(user);

    if (user.roleCode === 'CUSTOMER') {
      await this.notificationsService?.loginSucceeded(user.id);
    }

    return {
      accessToken,
      user: this.toPublicUser(user),
    };
  }

  async getProfile(userId: number) {
    const user =
      await this.usersRepository.findById(userId);

    if (!user || !user.isActive) {
      throw new UnauthorizedException(
        'Tài khoản không tồn tại hoặc không hoạt động.',
      );
    }

    return this.toPublicUser(user);
  }

  async updateCustomerProfile(
    authenticatedUser: AuthenticatedUser,
    dto: UpdateCustomerProfileDto,
  ) {
    if (
      dto.fullName === undefined &&
      dto.phone === undefined &&
      dto.avatarUrl === undefined
    ) {
      throw new BadRequestException(
        'At least one editable profile field is required.',
      );
    }

    if (
      dto.fullName !== undefined &&
      dto.fullName.trim().length < 2
    ) {
      throw new BadRequestException(
        'Full name must contain at least 2 characters.',
      );
    }

    const user = await this.usersRepository.updateCustomerProfile(
      authenticatedUser.id,
      {
        fullName: dto.fullName?.trim(),
        phone:
          dto.phone === undefined ? undefined : dto.phone || null,
        avatarUrl:
          dto.avatarUrl === undefined ? undefined : dto.avatarUrl || null,
      },
    );

    if (!user) {
      throw new UnauthorizedException(
        'Customer account is not available.',
      );
    }

    return this.toPublicUser(user);
  }

  async changeCustomerPassword(
    authenticatedUser: AuthenticatedUser,
    dto: ChangePasswordDto,
  ) {
    const user = await this.usersRepository.findById(
      authenticatedUser.id,
    );

    if (!user || !user.isActive || user.roleCode !== 'CUSTOMER') {
      throw new UnauthorizedException(
        'Customer account is not available.',
      );
    }

    const currentPasswordMatches = await bcrypt.compare(
      dto.currentPassword,
      user.passwordHash,
    );
    if (!currentPasswordMatches) {
      throw new UnauthorizedException(
        'Current password is incorrect.',
      );
    }

    const reusesCurrentPassword = await bcrypt.compare(
      dto.newPassword,
      user.passwordHash,
    );
    if (reusesCurrentPassword) {
      throw new BadRequestException(
        'New password must be different from the current password.',
      );
    }

    const passwordHash = await bcrypt.hash(
      dto.newPassword,
      AuthService.PASSWORD_ROUNDS,
    );
    const updated =
      await this.usersRepository.updateCustomerPasswordHash(
        user.id,
        passwordHash,
        user.passwordHash,
      );

    if (!updated) {
      throw new ConflictException(
        'Password changed concurrently. Please try again.',
      );
    }

    return { message: 'Password changed successfully.' };
  }

  private async createAccessToken(
    user: AuthUserRecord,
  ): Promise<string> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roleCode: user.roleCode,
    };

    return this.jwtService.signAsync(payload);
  }

  private toPublicUser(user: AuthUserRecord) {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      roleCode: user.roleCode,
    };
  }

  private isUniqueViolation(error: unknown): boolean {
    if (
      typeof error !== 'object' ||
      error === null ||
      !('code' in error)
    ) {
      return false;
    }

    return (
      (error as { code?: unknown }).code === '23505'
    );
  }
}
