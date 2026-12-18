import type { LmStudioConfig } from '../../types/settings';
import {
  buildLlmSystemPrompt,
  buildLlmUserPrompt,
  buildSingleLineSystemPrompt,
  buildSingleLineUserPrompt,
  cleanSingleLineTranslation,
  TRANSLATION_JSON_SCHEMA,
  translateLlmBatchWithRecovery,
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

function combineSignals(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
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
  data?: Array<{ id?: string }>;
}
interface ChatCompletionsResponse {
  model?: string;
  choices?: Array<{ message?: { content?: string } }>;
  error?: { message?: string };
}

export function isDedicatedMtModel(modelName: string): boolean {
  return /(?:hy-mt|hunyuan-mt|madlad|nllb|towerinstruct)/i.test(modelName);
}

const detectedModelCache = new Map<string, { model: string; fetchedAt: number }>();
const MODEL_CACHE_TTL_MS = 60_000;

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
      const res = await fetch(`${this.baseUrl}/models`, { method: 'GET', signal: sig });
      if (!res.ok) throw new Error(`LM Studio HTTP ${res.status}`);
      const data = (await res.json()) as ModelsApiResponse;
      return (data.data ?? []).map((m) => m.id?.trim() ?? '').filter(Boolean);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new Error(`LM Studio недоступна (${this.baseUrl}). Запустите Local Server в LM Studio.`);
    } finally {
      cleanup();
    }
  }

  private pickChatModel(models: string[]): string {
    if (models.length === 0) {
      throw new Error('В LM Studio не загружена модель. Загрузите GGUF-модель (например, hy-mt2-7b или gemma-4-e4b).');
    }
    return models.find((id) => !/embed|bge-|nomic-embed/i.test(id)) ?? models[0];
  }

  async resolveModel(signal?: AbortSignal, bypassCache = false): Promise<string> {
    if (this.configuredModel.toLowerCase() !== 'auto') return this.configuredModel;
    const cached = detectedModelCache.get(this.baseUrl);
    if (!bypassCache && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) return cached.model;
    const picked = this.pickChatModel(await this.listModels(signal));
    detectedModelCache.set(this.baseUrl, { model: picked, fetchedAt: Date.now() });
    return picked;
  }

  async resolveModelKey(signal?: AbortSignal): Promise<string> {
    try {
      return `lmstudio:${await this.resolveModel(signal)}`;
    } catch {
      return `lmstudio:${this.configuredModel || 'auto'}`;
    }
  }

  private async runChat(
    model: string,
    systemPrompt: string | null,
    userPrompt: string,
    useJsonSchema: boolean,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<string> {
    const messages = systemPrompt
      ? [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ]
      : [{ role: 'user', content: userPrompt }];

    const callOnce = async (withSchema: boolean): Promise<string> => {
      const { signal: sig, cleanup } = combineSignals(signal, timeoutMs);
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            temperature: 0.15,
            // Батчи маленькие (см. batchLimitsForProvider) — такого запаса хватает,
            // а модель не уходит в бесконечную генерацию
            max_tokens: 2048,
            stream: false,
            messages,
            ...(withSchema
              ? { response_format: { type: 'json_schema', json_schema: TRANSLATION_JSON_SCHEMA } }
              : {}),
          }),
          signal: sig,
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          if (withSchema && res.status === 400) return callOnce(false);
          throw new Error(`LM Studio HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`);
        }
        const json = (await res.json()) as ChatCompletionsResponse;
        const content = json.choices?.[0]?.message?.content;
        if (!content) throw new Error(json.error?.message || 'LM Studio вернула пустой ответ');
        return content;
      } finally {
        cleanup();
      }
    };
    return callOnce(useJsonSchema);
  }

  async translateBatch(input: TranslationBatchInput, signal: AbortSignal): Promise<TranslationBatchOutput> {
    if (input.items.length === 0) return { translations: {} };
    const model = await this.resolveModel(signal);

    // Специализированные MT-модели (HY-MT и т.п.) JSON-батчи склеивают — им по одному фрагменту
    if (isDedicatedMtModel(model)) {
      const translations: Record<number, string> = {};
      const failures: Error[] = [];
      for (const item of input.items) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        try {
          const raw = await this.runChat(
            model,
            null,
            `Translate the following fragment from a web page into Russian, without additional explanation. Keep proper nouns and brand names in their original spelling.\n\n${item.text}`,
            false,
            signal,
            60_000,
          );
          translations[item.id] = cleanSingleLineTranslation(item.text, raw);
        } catch (err) {
          if (signal.aborted) throw err;
          failures.push(err instanceof Error ? err : new Error(String(err)));
        }
      }
      if (Object.keys(translations).length === 0 && failures.length > 0) throw failures[0];
      return { translations, resolvedModel: model };
    }

    const sys = buildLlmSystemPrompt();
    const translations = await translateLlmBatchWithRecovery(
      input,
      signal,
      (batch) => this.runChat(model, sys, buildLlmUserPrompt(batch), true, signal, 60_000),
      (item) => this.runChat(model, buildSingleLineSystemPrompt(), buildSingleLineUserPrompt(item.text), false, signal, 45_000),
    );
    return { translations, resolvedModel: model };
  }

  async healthCheck(signal?: AbortSignal): Promise<ProviderHealthResult> {
    try {
      const models = await this.listModels(signal);
      if (models.length === 0) return { ok: false, message: 'LM Studio отвечает, но модель не загружена.' };
      const resolved = await this.resolveModel(signal).catch(() => models[0]);
      return { ok: true, models, resolvedModel: resolved, message: `LM Studio готова · ${resolved}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'LM Studio недоступна' };
    }
  }
}
