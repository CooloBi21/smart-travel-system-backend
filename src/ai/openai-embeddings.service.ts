import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface OpenAiEmbeddingResponse {
  data?: Array<{
    index: number;
    embedding: number[];
  }>;
  error?: {
    message?: string;
  };
}

export interface EmbeddingBatchResult {
  embeddings: number[][];
  model: string;
}

@Injectable()
export class OpenAiEmbeddingsService {
  private readonly logger = new Logger(OpenAiEmbeddingsService.name);
  private readonly apiKey: string | null;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly configService: ConfigService) {
    this.apiKey = this.configService.get<string>('OPENAI_API_KEY')?.trim() || null;
    this.model = this.configService.get<string>('OPENAI_EMBEDDING_MODEL')?.trim()
      || 'text-embedding-3-small';
    this.baseUrl = (
      this.configService.get<string>('OPENAI_API_BASE_URL')?.trim()
      || 'https://api.openai.com/v1'
    ).replace(/\/$/, '');
    this.timeoutMs = Number(
      this.configService.get<string>('OPENAI_EMBEDDING_TIMEOUT_MS') ?? 15000,
    );
  }

  isConfigured(): boolean {
    return this.apiKey !== null;
  }

  getModel(): string {
    return this.model;
  }

  async embed(inputs: string[]): Promise<EmbeddingBatchResult> {
    if (!this.apiKey) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }

    if (inputs.length === 0) {
      return { embeddings: [], model: this.model };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          input: inputs,
          encoding_format: 'float',
        }),
        signal: controller.signal,
      });
      const payload = await response.json() as OpenAiEmbeddingResponse;

      if (!response.ok) {
        throw new Error(
          payload.error?.message || `OpenAI embeddings returned HTTP ${response.status}.`,
        );
      }

      const ordered = [...(payload.data ?? [])].sort((a, b) => a.index - b.index);
      if (
        ordered.length !== inputs.length
        || ordered.some((item) => !Array.isArray(item.embedding) || item.embedding.length === 0)
      ) {
        throw new Error('OpenAI embeddings response has an unexpected shape.');
      }

      return {
        embeddings: ordered.map((item) => item.embedding),
        model: this.model,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown embeddings error.';
      this.logger.warn(`Embeddings request failed; recommendation fallback will be used: ${message}`);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
