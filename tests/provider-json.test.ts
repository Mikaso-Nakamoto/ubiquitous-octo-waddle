import { describe, expect, it } from 'vitest';
import {
  buildMarkedBatch,
  parseMarkedBatch,
} from '../src/lib/providers/google-translate';
import {
  parseLlmTranslationJson,
  translateLlmBatchWithRecovery,
} from '../src/lib/providers/types';

describe('provider JSON and batch parsers', () => {
  it('parses strict JSON schema response from LM Studio / OpenAI / Gemini', () => {
    const raw = JSON.stringify({
      translations: [
        { id: 10, ru: 'Привет, мир!' },
        { id: 11, ru: 'Это потоковый перевод.' },
      ],
    });

    expect(parseLlmTranslationJson(raw, [10, 11])).toEqual({
      10: 'Привет, мир!',
      11: 'Это потоковый перевод.',
    });
  });

  it('strips Qwen3 <think> blocks and markdown fences before parsing JSON', () => {
    const raw = `<think>Translating carefully...</think>
\`\`\`json
{
  "translations": [
    { "id": 0, "ru": "Добро пожаловать в курс." },
    { "id": 1, "ru": "Начнём с настройки API." }
  ]
}
\`\`\``;

    expect(parseLlmTranslationJson(raw, [0, 1])).toEqual({
      0: 'Добро пожаловать в курс.',
      1: 'Начнём с настройки API.',
    });
  });

  it('strips Gemma 4 <|channel>thought...<channel|> reasoning blocks', () => {
    const raw = `<|channel>thought
Let me translate these two lines naturally.
<channel|>{"translations":[{"id":2,"ru":"Gemma 4 работает отлично."}]}`;

    expect(parseLlmTranslationJson(raw, [2])).toEqual({
      2: 'Gemma 4 работает отлично.',
    });
  });

  it('parses flat id->text map fallback and ignores unexpected ids', () => {
    const raw = '{"4": "Четыре", "5": "Пять", "99": "Лишнее"}';
    expect(parseLlmTranslationJson(raw, [4, 5])).toEqual({
      4: 'Четыре',
      5: 'Пять',
    });
  });

  it('throws on non-JSON garbage', () => {
    expect(() => parseLlmTranslationJson('Sorry, cannot help.', [0])).toThrow();
  });

  it('recovers via recursive split when an LLM drops an item in a batch (prevents blank gaps & ID shifts)', async () => {
    const controller = new AbortController();
    const calls: number[][] = [];

    const translations = await translateLlmBatchWithRecovery(
      {
        videoTitle: 'AI Fluency',
        items: [
          { id: 10, text: 'Line ten' },
          { id: 11, text: 'Line eleven' },
          { id: 12, text: 'Line twelve' },
          { id: 13, text: 'Line thirteen' },
        ],
        previousContext: [],
      },
      controller.signal,
      async (batch) => {
        calls.push(batch.items.map((i) => i.id));
        // Simulate 7B model dropping id 11 on the 4-item batch
        if (batch.items.length === 4) {
          return JSON.stringify({
            translations: [
              { id: 10, ru: 'Строка 10' },
              { id: 12, ru: 'Строка 12' },
              { id: 13, ru: 'Строка 13' },
            ],
          });
        }
        return JSON.stringify({
          translations: batch.items.map((it) => ({ id: it.id, ru: `RU:${it.id}` })),
        });
      },
      async (item) => `PLAIN:${item.id}`,
    );

    expect(calls).toEqual([
      [10, 11, 12, 13],
      [10, 11],
      [12, 13],
    ]);
    expect(translations).toEqual({
      10: 'RU:10',
      11: 'RU:11',
      12: 'RU:12',
      13: 'RU:13',
    });
  });

  it('falls back to plain text on single-item JSON failure', async () => {
    const controller = new AbortController();
    const translations = await translateLlmBatchWithRecovery(
      {
        videoTitle: 'Demo',
        items: [{ id: 7, text: 'Used by millions.' }],
        previousContext: [],
      },
      controller.signal,
      async () => 'NOT JSON AT ALL',
      async () => '<|channel>thought\nok<channel|>«Используется миллионами.»',
    );

    expect(translations).toEqual({ 7: 'Используется миллионами.' });
  });

  it('builds and parses Google Translate marked batches even with inserted spaces', () => {
    const items = [
      { id: 20, text: 'First sentence.' },
      { id: 21, text: 'Second sentence.' },
    ];
    const batch = buildMarkedBatch(items);
    expect(batch).toBe('§§0§§ First sentence.\n§§1§§ Second sentence.');

    // Simulate Google Translate adding spaces inside marker
    const googleOutput = '§ § 0 § § Первое предложение.\n§§ 1 §§ Второе предложение.';
    expect(parseMarkedBatch(googleOutput, items)).toEqual({
      20: 'Первое предложение.',
      21: 'Второе предложение.',
    });
  });
});
