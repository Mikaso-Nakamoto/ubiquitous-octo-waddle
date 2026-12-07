import type { GeminiConfig } from '../../types/settings';
import {
  buildSummarySystemPrompt,
  buildSummaryUserPrompt,
  parseSummaryJson,
} from '../summary';
import {
  buildLlmSystemPrompt,
  buildLlmUserPrompt,
  buildSingleLineSystemPrompt,
  buildSingleLineUserPrompt,
  ProviderRateLimitError,
  translateLlmBatchWithRecovery,
  type ProviderHealthResult,
  type SummaryGenerationOutput,
  type TranslationBatchInput,
  type TranslationBatchOutput,
  type TranslationProvider,
} from './types';

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

export class GeminiProvider implements TranslationProvider {
  readonly id = 'gemini';
  private readonly apiKey: string;
  private readonly model: string;

  constructor(config: GeminiConfig) {
    this.apiKey = config.apiKey.trim();
    this.model = config.model.trim() || 'gemini-3.5-flash-lite';
  }

  private getEndpoint(): string {
    const encodedModel = encodeURIComponent(this.model);
    const encodedKey = encodeURIComponent(this.apiKey);
    return `https://generativelanguage.googleapis.com/v1beta/models/${encodedModel}:generateContent?key=${encodedKey}`;
  }

  private async runGenerate(
    systemPrompt: string,
    userPrompt: string,
    jsonMode: boolean,
    signal: AbortSignal,
  ): Promise<string> {
    if (!this.apiKey) {
      throw new Error('Укажите Gemini API Key в настройках расширения.');
    }

    const res = await fetch(this.getEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig: {
          temperature: 0.15,
          ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal,
    });

    if (res.status === 429) {
      throw new ProviderRateLimitError('Gemini API: превышен лимит запросов (HTTP 429).');
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`);
    }

    const json = (await res.json()) as GeminiResponse;
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    if (!text) {
      throw new Error(json.error?.message || 'Gemini вернула пустой ответ');
    }
    return text;
  }

  async translateBatch(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput> {
    if (input.items.length === 0) {
      return { translations: {} };
    }

    const sys = buildLlmSystemPrompt();
    const translations = await translateLlmBatchWithRecovery(
      input,
      signal,
      (batch) => this.runGenerate(sys, buildLlmUserPrompt(batch), true, signal),
      (item) =>
        this.runGenerate(
          buildSingleLineSystemPrompt(),
          buildSingleLineUserPrompt(item.text, input.videoTitle, input.channelName),
          false,
          signal,
        ),
    );

    return { translations, resolvedModel: this.model };
  }

  async summarizeTranscript(
    input: { videoTitle: string; channelName: string; transcript: string },
    signal: AbortSignal,
  ): Promise<SummaryGenerationOutput> {
    const text = await this.runGenerate(
      buildSummarySystemPrompt(),
      buildSummaryUserPrompt(input.videoTitle, input.channelName, input.transcript),
      true,
      signal,
    );
    const parsed = parseSummaryJson(text);
    return { ...parsed, resolvedModel: this.model };
  }

  async healthCheck(signal?: AbortSignal): Promise<ProviderHealthResult> {
    if (!this.apiKey) {
      return { ok: false, message: 'Введите Gemini API Key.' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    signal?.addEventListener('abort', () => controller.abort(), { once: true });

    try {
      const res = await this.translateBatch(
        {
          videoTitle: 'Connection test',
          items: [{ id: 0, text: 'Hello world' }],
          previousContext: [],
        },
        controller.signal,
      );
      const sample = res.translations[0] ?? 'OK';
      return {
        ok: true,
        resolvedModel: this.model,
        message: `Gemini готова (${this.model}): «${sample}»`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Ошибка подключения к Gemini',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
