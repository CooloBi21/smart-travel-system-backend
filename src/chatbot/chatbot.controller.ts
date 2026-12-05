import {
  Body,
  Controller,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import { ChatbotService } from './chatbot.service';
import { SendMessageDto } from './dto/send-message.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';

@Controller('chatbot')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CUSTOMER')
export class ChatbotController {
  constructor(
    private readonly chatbotService: ChatbotService,
  ) {}

  @Post('messages')
  async sendMessage(
    @Req() request: {
      user: {
        id: number;
      };
    },
    @Body() dto: SendMessageDto,
  ) {
    return this.chatbotService.generateResponse(
      request.user.id,
      dto.message,
      dto.sessionId,
    );
  }
}
