import type { OpenAiCompatConfig } from '../../types/settings';
import {
  buildSummarySystemPrompt,
  buildSummaryUserPrompt,
  parseSummaryJson,
} from '../summary';
import {
  buildLlmSystemPrompt,
  buildLlmUserPrompt,
  parseLlmTranslationJson,
  ProviderRateLimitError,
  type ProviderHealthResult,
  type SummaryGenerationOutput,
  type TranslationBatchInput,
  type TranslationBatchOutput,
  type TranslationProvider,
} from './types';

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '') || 'https://api.openai.com/v1';
}

interface ChatResponse {
  model?: string;
  choices?: Array<{
    message?: { content?: string };
  }>;
  error?: { message?: string };
}

export class OpenAiCompatProvider implements TranslationProvider {
  readonly id = 'openai';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(config: OpenAiCompatConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.apiKey = config.apiKey.trim();
    this.model = config.model.trim() || 'gpt-4o-mini';
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      h['Authorization'] = `Bearer ${this.apiKey}`;
    }
    return h;
  }

  private async runChat(
    systemPrompt: string,
    userPrompt: string,
    useJsonObject: boolean,
    signal: AbortSignal,
  ): Promise<string> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        model: this.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        ...(useJsonObject ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal,
    });

    if (res.status === 429) {
      throw new ProviderRateLimitError('API вернул лимит запросов (HTTP 429).');
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (useJsonObject && res.status === 400) {
        return await this.runChat(systemPrompt, userPrompt, false, signal);
      }
      throw new Error(
        `OpenAI API HTTP ${res.status}${text ? `: ${text.slice(0, 140)}` : ''}`,
      );
    }

    const json = (await res.json()) as ChatResponse;
    const content = json.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error(json.error?.message || 'Пустой ответ от OpenAI-совместимого API');
    }
    return content;
  }

  async translateBatch(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput> {
    if (input.items.length === 0) {
      return { translations: {} };
    }

    const expectedIds = input.items.map((i) => i.id);
    const sys = buildLlmSystemPrompt();
    const usr = buildLlmUserPrompt(input);

    try {
      const content = await this.runChat(sys, usr, true, signal);
      const translations = parseLlmTranslationJson(content, expectedIds);
      return { translations, resolvedModel: this.model };
    } catch (err) {
      if (signal.aborted || err instanceof ProviderRateLimitError) throw err;
      const retry = await this.runChat(sys, usr, false, signal);
      const translations = parseLlmTranslationJson(retry, expectedIds);
      return { translations, resolvedModel: this.model };
    }
  }

  async summarizeTranscript(
    input: { videoTitle: string; channelName: string; transcript: string },
    signal: AbortSignal,
  ): Promise<SummaryGenerationOutput> {
    const sys = buildSummarySystemPrompt();
    const usr = buildSummaryUserPrompt(
      input.videoTitle,
      input.channelName,
      input.transcript,
    );
    const content = await this.runChat(sys, usr, true, signal);
    const parsed = parseSummaryJson(content);
    return { ...parsed, resolvedModel: this.model };
  }

  async healthCheck(signal?: AbortSignal): Promise<ProviderHealthResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    signal?.addEventListener('abort', () => controller.abort(), { once: true });

    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: this.headers(),
        signal: controller.signal,
      });
      if (res.ok) {
        return {
          ok: true,
          resolvedModel: this.model,
          message: `Соединение успешно · ${this.model}`,
        };
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: 'Неверный API-ключ (HTTP 401/403).' };
      }
      return { ok: false, message: `Сервер вернул HTTP ${res.status}` };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Ошибка подключения к API',
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
