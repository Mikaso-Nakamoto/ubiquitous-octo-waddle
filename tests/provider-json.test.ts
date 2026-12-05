import { describe, expect, it } from 'vitest';
import {
  buildMarkedBatch,
  parseMarkedBatch,
} from '../src/lib/providers/google-translate';
import { parseLlmTranslationJson } from '../src/lib/providers/types';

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
