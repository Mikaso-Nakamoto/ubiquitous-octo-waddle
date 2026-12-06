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
  buildSingleLineSystemPrompt,
  buildSingleLineUserPrompt,
  cleanSingleLineTranslation,
  TRANSLATION_JSON_SCHEMA,
  translateLlmBatchWithRecovery,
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

export function isDedicatedMtModel(modelName: string): boolean {
  return /(?:hy-mt|hunyuan-mt|madlad|nllb|towerinstruct)/i.test(modelName);
}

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

  private async runChat(
    model: string,
    systemPrompt: string | null,
    userPrompt: string,
    jsonSchema: unknown | null,
    signal: AbortSignal,
    timeoutMs: number,
    temperature = 0.15,
  ): Promise<string> {
    const messages = systemPrompt
      ? [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ]
      : [{ role: 'user', content: userPrompt }];

    const callOnce = async (useSchema: boolean): Promise<string> => {
      const { signal: sig, cleanup } = combineSignals(signal, timeoutMs);
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            temperature,
            stream: false,
            messages,
            ...(useSchema && jsonSchema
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

    return callOnce(Boolean(jsonSchema));
  }

  async translateBatch(
    input: TranslationBatchInput,
    signal: AbortSignal,
  ): Promise<TranslationBatchOutput> {
    if (input.items.length === 0) {
      return { translations: {} };
    }

    const model = await this.resolveModel(signal);

    // Dedicated MT models (e.g. Tencent HY-MT2-7B) are trained for single-segment
    // translation; multi-cue JSON schemas make them merge sentences across IDs and shift
    // timestamps. Per-cue native translation keeps 100% alignment and we still pass the
    // video title + channel so brands (e.g. "Anthropic" misheard by ASR as "entropic")
    // are not translated literally. Cue text itself is also glossary-corrected upstream.
    if (isDedicatedMtModel(model)) {
      const contextBits: string[] = [];
      if (input.videoTitle.trim()) {
        contextBits.push(`the video "${input.videoTitle.trim()}"`);
      }
      if (input.channelName?.trim()) {
        contextBits.push(`the YouTube channel "${input.channelName.trim()}"`);
      }
      const contextPrefix =
        contextBits.length > 0 ? `, a segment from ${contextBits.join(' on ')},` : '';

      const translations: Record<number, string> = {};
      const failures: Error[] = [];
      for (const item of input.items) {
        if (signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        try {
          const raw = await this.runChat(
            model,
            null,
            `Translate the following segment${contextPrefix} into Russian, without additional explanation. Keep proper nouns and brand names in their original spelling.\n\n${item.text}`,
            null,
            signal,
            60000, // HY-MT2-7B over a remote (VPN/LAN) endpoint can be slow on long segments
            0.05,
          );
          translations[item.id] = cleanSingleLineTranslation(item.text, raw);
        } catch (err) {
          if (signal.aborted) throw err;
          // A single stubborn/failed sentence must not sink the whole batch:
          // skip it, let the other windows translate. Missing ids are retried
          // later by the content script, and English text is shown as a last resort.
          failures.push(err instanceof Error ? err : new Error(String(err)));
          console.warn('[babel-fish] HY-MT segment failed:', err);
        }
      }
      // Total failure (LM Studio down / model unloaded) — surface it loudly
      // instead of silently emitting an all-English result.
      if (Object.keys(translations).length === 0 && failures.length > 0) {
        throw failures[0];
      }
      return { translations, resolvedModel: model };
    }

    const sys = buildLlmSystemPrompt();

    const translations = await translateLlmBatchWithRecovery(
      input,
      signal,
      (batch) =>
        this.runChat(
          model,
          sys,
          buildLlmUserPrompt(batch),
          TRANSLATION_JSON_SCHEMA,
          signal,
          60000,
        ),
      (item) =>
        this.runChat(
          model,
          buildSingleLineSystemPrompt(),
          buildSingleLineUserPrompt(item.text, input.videoTitle, input.channelName),
          null,
          signal,
          45000,
        ),
    );

    return { translations, resolvedModel: model };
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

    const content = await this.runChat(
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
