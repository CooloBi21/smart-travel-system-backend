import { Module } from '@nestjs/common';

import { AiService } from './ai.service';
import { RuleBasedAiProvider } from './providers/rule-based-ai.provider';
import { OpenAiEmbeddingsService } from './openai-embeddings.service';
import { GeminiEmbeddingsService } from './gemini-embeddings.service';
import { EmbeddingProviderService } from './embedding-provider.service';

@Module({
  providers: [
    AiService,
    OpenAiEmbeddingsService,
    GeminiEmbeddingsService,
    EmbeddingProviderService,
    {
      provide: 'AI_PROVIDER',
      useClass: RuleBasedAiProvider,
    },
  ],
  exports: [
    AiService,
    OpenAiEmbeddingsService,
    GeminiEmbeddingsService,
    EmbeddingProviderService,
  ],
})
export class AiModule {}
