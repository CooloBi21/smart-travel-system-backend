import { Module } from '@nestjs/common';

import { AiService } from './ai.service';
import { GeminiChatService } from './gemini-chat.service';
import { GeminiSentimentService } from './gemini-sentiment.service';
import { RuleBasedAiProvider } from './providers/rule-based-ai.provider';
import { OpenAiEmbeddingsService } from './openai-embeddings.service';
import { GeminiEmbeddingsService } from './gemini-embeddings.service';
import { EmbeddingProviderService } from './embedding-provider.service';

@Module({
  providers: [
    GeminiSentimentService,
    AiService,
    GeminiChatService,
    OpenAiEmbeddingsService,
    GeminiEmbeddingsService,
    EmbeddingProviderService,
    {
      provide: 'AI_PROVIDER',
      useClass: RuleBasedAiProvider,
    },
  ],
  exports: [
    GeminiSentimentService,
    AiService,
    GeminiChatService,
    OpenAiEmbeddingsService,
    GeminiEmbeddingsService,
    EmbeddingProviderService,
  ],
})
export class AiModule {}
