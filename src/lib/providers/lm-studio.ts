import type { LmStudioConfig } from '../../types/settings';
import {
  buildLlmSystemPrompt,
  buildLlmUserPrompt,
  parseLlmTranslationJson,
  TRANSLATION_JSON_SCHEMA,
  type ProviderHealthResult,
  type TranslationBatchInput,
  type TranslationBatchOutput,
  type TranslationProvider,
} from './types';

function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://127.0.0.1:1234/v1';
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
}

function combineSignals(parent: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Таймаут запроса к LM Studio')), timeoutMs);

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
      const models = (data.data ?? [])
        .map((m) => m.id?.trim() ?? '')
        .filter((id) => id.length > 0);
      return models;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      throw new Error(
        `LM Studio недоступна по адресу ${this.baseUrl}. Запустите Local Server в LM Studio.`,
      );
    } finally {
      cleanup();
    }
  }

  private pickChatModel(models: string[]): string {
    if (models.length === 0) {
      throw new Error(
        'В LM Studio не загружена ни одна модель. Загрузите GGUF-модель (например, translategemma-4b или qwen3-8b).',
      );
    }
    const nonEmbed = models.find((id) => !/embed|bge-|nomic-embed/i.test(id));
    return nonEmbed ?? models[0];
  }

  private async resolveModel(signal: AbortSignal): Promise<string> {
    if (this.configuredModel && this.configuredModel.toLowerCase() !== 'auto') {
      return this.configuredModel;
    }
    const models = await this.listModels(signal);
    return this.pickChatModel(models);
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

    const requestBody = (useSchema: boolean) => ({
      model,
      temperature: 0.2,
      stream: false,
      messages: [
        { role: 'system', content: buildLlmSystemPrompt() },
        { role: 'user', content: buildLlmUserPrompt(input) },
      ],
      ...(useSchema
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: TRANSLATION_JSON_SCHEMA,
            },
          }
        : {}),
    });

    const callOnce = async (useSchema: boolean): Promise<string> => {
      const { signal: sig, cleanup } = combineSignals(signal, 60000);
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody(useSchema)),
          signal: sig,
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          if (useSchema && res.status === 400) {
            // Some model templates/builds reject json_schema — fallback to plain JSON prompt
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

    try {
      const content = await callOnce(true);
      const translations = parseLlmTranslationJson(content, expectedIds);
      return { translations, resolvedModel: model };
    } catch (firstErr) {
      if (signal.aborted) throw firstErr;
      // Retry once without strict schema if JSON parsing failed
      const retryContent = await callOnce(false);
      const translations = parseLlmTranslationJson(retryContent, expectedIds);
      return { translations, resolvedModel: model };
    }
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

      return {
        ok: true,
        models,
        resolvedModel: resolved,
        message: `LM Studio готова · модель: ${resolved}`,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Не удалось подключиться к LM Studio',
      };
    }
  }
}
