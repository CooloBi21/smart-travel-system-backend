import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FavoritesController } from './favorites.controller';
import { FavoritesRepository } from './favorites.repository';
import { FavoritesService } from './favorites.service';
import { BehaviorController } from './behavior.controller';

@Module({ imports: [AuthModule], controllers: [FavoritesController, BehaviorController], providers: [FavoritesService, FavoritesRepository] })
export class FavoritesModule {}
