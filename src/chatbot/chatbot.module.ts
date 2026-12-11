
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { AiModule } from '../ai/ai.module';
import { DeparturesModule } from '../departures/departures.module';
import { RecommendationModule } from '../recommendation/recommendation.module';
import { TravelStylesModule } from '../travel-styles/travel-styles.module';

import { ChatbotController } from './chatbot.controller';
import { ChatbotRepository } from './chatbot.repository';
import { ChatbotService } from './chatbot.service';

@Module({
  imports: [
    AuthModule,
    AiModule,
    RecommendationModule,
    DeparturesModule,
    TravelStylesModule,
  ],
  controllers: [
    ChatbotController,
  ],
  providers: [
    ChatbotRepository,
    ChatbotService,
  ],
  exports: [
    ChatbotService,
  ],
})
export class ChatbotModule {}

