import type { LmStudioConfig } from '../../types/settings';
import {
  buildSummarySystemPrompt,
  buildSummaryUserPrompt,
  parseSummaryJson,
  SUMMARY_JSON_SCHEMA,
} from '../summary';
import {
  buildLlmSystemPrompt,
  buildLlmUserPrompt,
  parseLlmTranslationJson,
  TRANSLATION_JSON_SCHEMA,
  type ProviderHealthResult,
  type SummaryGenerationOutput,
  type TranslationBatchInput,
  type TranslationBatchOutput,
  type TranslationProvider,
} from './types';

function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://127.0.0.1:1234/v1';
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
}

function combineSignals(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error('Таймаут запроса к LM Studio')),
    timeoutMs,
  );

  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) {
      clearTimeout(timer);
      controller.abort(parent.reason);
    } else {
      parent.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

interface ModelsApiResponse {
  data?: Array<{ id?: string; object?: string }>;
}

interface ChatCompletionsResponse {
  model?: string;
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  error?: { message?: string };
}

// Short-lived cache of detected active model per baseUrl so switching models in LM Studio
// updates cache keys within seconds without hitting /v1/models on every chunk.
const detectedModelCache = new Map<string, { model: string; fetchedAt: number }>();
const MODEL_CACHE_TTL_MS = 8000;

export class LmStudioProvider implements TranslationProvider {
  readonly id = 'lmstudio';
  private readonly baseUrl: string;
  private readonly configuredModel: string;

  constructor(config: LmStudioConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.configuredModel = config.model.trim() || 'auto';
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    const { signal: sig, cleanup } = combineSignals(signal, 8000);
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        method: 'GET',
        signal: sig,
      });
      if (!res.ok) {
        throw new Error(`LM Studio HTTP ${res.status}`);
      }
      const data = (await res.json()) as ModelsApiResponse;
      return (data.data ?? [])
        .map((m) => m.id?.trim() ?? '')
        .filter((id) => id.length > 0);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      throw new Error(
        `LM Studio недоступна (${this.baseUrl}). Запустите Local Server в LM Studio.`,
      );
    } finally {
      cleanup();
    }
  }

  private pickChatModel(models: string[]): string {
    if (models.length === 0) {
      throw new Error(
        'В LM Studio не загружена модель. Загрузите GGUF-модель (например, hy-mt2-7b или gemma-4-e4b).',
      );
    }
    const nonEmbed = models.find((id) => !/embed|bge-|nomic-embed/i.test(id));
    return nonEmbed ?? models[0];
  }

  async resolveModel(signal?: AbortSignal, bypassCache = false): Promise<string> {
    if (this.configuredModel && this.configuredModel.toLowerCase() !== 'auto') {
      return this.configuredModel;
    }

    const cached = detectedModelCache.get(this.baseUrl);
    if (!bypassCache && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) {
      return cached.model;
    }

    const models = await this.listModels(signal);
    const picked = this.pickChatModel(models);
    detectedModelCache.set(this.baseUrl, { model: picked, fetchedAt: Date.now() });
    return picked;
  }

  async resolveModelKey(signal?: AbortSignal): Promise<string> {
    try {
      const model = await this.resolveModel(signal);
      return `lmstudio:${model}`;
    } catch {
      return `lmstudio:${this.configuredModel || 'auto'}`;
    }
  }

  private async runChatJson(
    model: string,
    systemPrompt: string,
    userPrompt: string,
    jsonSchema: unknown,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<string> {
    const callOnce = async (useSchema: boolean): Promise<string> => {
      const { signal: sig, cleanup } = combineSignals(signal, timeoutMs);
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            stream: false,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            ...(useSchema
              ? {
                  response_format: {
                    type: 'json_schema',
                    json_schema: jsonSchema,
                  },
                }
              : {}),
          }),
          signal: sig,
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          if (useSchema && res.status === 400) {
            return await callOnce(false);
          }
          throw new Error(
            `LM Studio HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`,
          );
        }

        const json = (await res.json()) as ChatCompletionsResponse;
        const content = json.choices?.[0]?.message?.content;
        if (!content) {
          throw new Error(json.error?.message || 'LM Studio вернула пустой ответ');
        }
        return content;
      } finally {
        cleanup();
      }
    };

    return callOnce(true);
  }

  async translateBatch(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput> {
    if (input.items.length === 0) {
      return { translations: {} };
    }

    const model = await this.resolveModel(signal);
    const expectedIds = input.items.map((i) => i.id);
    const sys = buildLlmSystemPrompt();
    const usr = buildLlmUserPrompt(input);

    try {
      const content = await this.runChatJson(
        model,
        sys,
        usr,
        TRANSLATION_JSON_SCHEMA,
        signal,
        60000,
      );
      const translations = parseLlmTranslationJson(content, expectedIds);
      return { translations, resolvedModel: model };
    } catch (firstErr) {
      if (signal.aborted) throw firstErr;
      // Retry once with plain prompt if strict schema or parsing failed
      const retryContent = await this.runChatJson(
        model,
        sys,
        usr,
        null,
        signal,
        60000,
      );
      const translations = parseLlmTranslationJson(retryContent, expectedIds);
      return { translations, resolvedModel: model };
    }
  }

  async summarizeTranscript(
    input: { videoTitle: string; channelName: string; transcript: string },
    signal: AbortSignal,
  ): Promise<SummaryGenerationOutput> {
    const model = await this.resolveModel(signal, true);
    const sys = buildSummarySystemPrompt();
    const usr = buildSummaryUserPrompt(
      input.videoTitle,
      input.channelName,
      input.transcript,
    );

    const content = await this.runChatJson(
      model,
      sys,
      usr,
      SUMMARY_JSON_SCHEMA,
      signal,
      90000,
    );
    const parsed = parseSummaryJson(content);
    return { ...parsed, resolvedModel: model };
  }

  async healthCheck(signal?: AbortSignal): Promise<ProviderHealthResult> {
    try {
      const models = await this.listModels(signal);
      if (models.length === 0) {
        return {
          ok: false,
          models: [],
          message: 'Сервер LM Studio запущен, но модель не загружена.',
        };
      }
      const resolved =
        this.configuredModel && this.configuredModel.toLowerCase() !== 'auto'
          ? this.configuredModel
          : this.pickChatModel(models);

      detectedModelCache.set(this.baseUrl, { model: resolved, fetchedAt: Date.now() });

      return {
        ok: true,
        models,
        resolvedModel: resolved,
        message: `LM Studio готова · ${resolved}`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Не удалось подключиться к LM Studio',
      };
    }
  }
}
