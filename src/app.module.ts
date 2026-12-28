import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module';
import { CompaniesModule } from './companies/companies.module';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { ToursModule } from './tours/tours.module';
import { DeparturesModule } from './departures/departures.module';
import { BookingsModule } from './bookings/bookings.module';
import { PaymentsModule } from './payments/payments.module';
import { RealtimeModule } from './realtime/realtime.module';
import { RecommendationModule } from './recommendation/recommendation.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { DestinationsModule } from './destinations/destinations.module';
import { CategoriesModule } from './categories/categories.module';
import { TravelStylesModule } from './travel-styles/travel-styles.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AiModule } from './ai/ai.module';
import { ChatbotModule } from './chatbot/chatbot.module';
import { ReviewsModule } from './reviews/reviews.module';
import { PlatformSettingsModule } from './platform-settings/platform-settings.module';
import { FavoritesModule } from './favorites/favorites.module';
import { EmailNotificationsModule } from './email-notifications/email-notifications.module';
import { EmailManagementModule } from './email-notifications/email-management.module';
import { PartnersModule } from './partners/partners.module';
import { NotificationsModule } from './notifications/notifications.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    DatabaseModule,
    HealthModule,
    AuthModule,
    CompaniesModule,
    ToursModule,
    DeparturesModule,
    BookingsModule,
    PaymentsModule,
    RealtimeModule,
    RecommendationModule,
    IngestionModule,
    DestinationsModule,
    CategoriesModule,
    TravelStylesModule,
    AnalyticsModule,
    AiModule,
    ChatbotModule,
    ReviewsModule,
    PlatformSettingsModule,
    FavoritesModule,
    EmailNotificationsModule,
    EmailManagementModule,
    NotificationsModule,
    PartnersModule,
  ],
})
export class AppModule {}
