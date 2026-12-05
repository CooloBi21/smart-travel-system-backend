import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type GeminiEmbeddingTask =
  | 'RETRIEVAL_QUERY'
  | 'RETRIEVAL_DOCUMENT';

@Injectable()
export class GeminiEmbeddingsService {
  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('GEMINI_API_KEY')?.trim(),
    );
  }

  getModel(): string {
    return (
      this.config.get<string>('GEMINI_EMBEDDING_MODEL') ||
      'gemini-embedding-001'
    );
  }

  async embed(
    text: string,
    taskType: GeminiEmbeddingTask = 'RETRIEVAL_DOCUMENT',
  ): Promise<number[]> {
    const apiKey = this.config
      .get<string>('GEMINI_API_KEY')
      ?.trim();

    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured');
    }

    if (!text?.trim()) {
      throw new Error('Embedding text cannot be empty');
    }

    const model = this.getModel();
    const timeoutMs = Number(
      this.config.get<string>('GEMINI_EMBEDDING_TIMEOUT_MS') ||
        15000,
    );

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      timeoutMs,
    );

    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:embedContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            model: `models/${model}`,
            content: {
              parts: [{ text: text.trim() }],
            },
            // The v1beta REST endpoint currently applies these fields at the
            // request root. Nested embedContentConfig was accepted but ignored.
            taskType,
            outputDimensionality: 768,
          }),
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        throw new Error(
          `Gemini Embeddings API failed: HTTP ${response.status}`,
        );
      }

      const result = (await response.json()) as {
        embedding?: {
          values?: number[];
        };
      };

      const values = result.embedding?.values;

      if (
        !Array.isArray(values) ||
        values.length !== 768 ||
        !values.every(
          (value) =>
            typeof value === 'number' &&
            Number.isFinite(value),
        )
      ) {
        const receivedDimensions = Array.isArray(values)
          ? values.length
          : 'missing';
        throw new Error(
          `Invalid Gemini embedding response: expected 768 dimensions, received ${receivedDimensions}`,
        );
      }

      return values;
    } finally {
      clearTimeout(timeout);
    }
  }
}
