import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { OpenAiEmbeddingsService } from './openai-embeddings.service';
import {
  GeminiEmbeddingsService,
  GeminiEmbeddingTask,
} from './gemini-embeddings.service';

interface EmbeddingResult {
  embeddings: number[][];
  model: string;
}

@Injectable()
export class EmbeddingProviderService {
  constructor(
    private readonly config: ConfigService,
    private readonly openai: OpenAiEmbeddingsService,
    private readonly gemini: GeminiEmbeddingsService,
  ) {}

  private getProvider(): string {
    return (
      this.config.get<string>('AI_EMBEDDING_PROVIDER') ||
      'gemini'
    ).trim().toLowerCase();
  }

  isConfigured(): boolean {
    const provider = this.getProvider();

    if (provider === 'gemini') {
      return this.gemini.isConfigured();
    }

    if (provider === 'openai') {
      return this.openai.isConfigured();
    }

    return false;
  }

  getModel(): string {
    const provider = this.getProvider();

    if (provider === 'gemini') {
      return `gemini:${this.gemini.getModel()}:d768:retrieval-v1`;
    }

    if (provider === 'openai') {
      return `openai:${this.openai.getModel()}:v1`;
    }

    throw new Error(`Unsupported embedding provider: ${provider}`);
  }

  async embed(
    inputs: string[],
    taskType: GeminiEmbeddingTask = 'RETRIEVAL_DOCUMENT',
  ): Promise<EmbeddingResult> {
    if (!this.isConfigured()) {
      throw new Error('Embedding provider is not configured.');
    }

    const provider = this.getProvider();
    const model = this.getModel();

    if (inputs.length === 0) {
      return { embeddings: [], model };
    }

    if (provider === 'openai') {
      const result = await this.openai.embed(inputs);

      return {
        embeddings: result.embeddings,
        model,
      };
    }

    if (provider === 'gemini') {
      const embeddings: number[][] = [];

      // Sequential requests avoid uncontrolled concurrency on provider quotas.
      for (const input of inputs) {
        embeddings.push(
          await this.gemini.embed(input, taskType),
        );
      }

      return {
        embeddings,
        model,
      };
    }

    throw new Error(`Unsupported embedding provider: ${provider}`);
  }
}
