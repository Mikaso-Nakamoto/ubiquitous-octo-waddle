import { describe, expect, it } from 'vitest';
import {
  buildMarkedBatch,
  containsBlockMarkers,
  extractGtxText,
  looksUntranslated,
  parseMarkedBatch,
  rebuildMarkedTranslation,
  splitSentences,
} from '../src/lib/providers/google-translate';

const items = [
  { id: 10, text: 'Hello world' },
  { id: 20, text: 'Read the docs' },
];

describe('gtx marked batch', () => {
  it('строит и парсит размеченный батч обратно по исходным id', () => {
    expect(buildMarkedBatch(items)).toBe('§§0§§ Hello world\n§§1§§ Read the docs');
    const parsed = parseMarkedBatch('§§0§§ Привет мир\n§§1§§ Читайте документацию', items);
    expect(parsed).toEqual({ 10: 'Привет мир', 20: 'Читайте документацию' });
  });
  it('терпит пробелы, которые Google вставляет вокруг §', () => {
    const parsed = parseMarkedBatch('§ § 0 § § Привет\n§ § 1 § § Документы', items);
    expect(parsed?.[10]).toBe('Привет');
  });
  it('возвращает null, если маркеры потерялись', () => {
    expect(parseMarkedBatch('Просто перевод без маркеров', items)).toBeNull();
  });
  it('rebuildMarkedTranslation собирает блок с маркерами по конструкции', () => {
    const original = 'For more information, please review our ⟦0⟧privacy policy⟦/0⟧ and ⟦1⟧terms⟦/1⟧.';
    expect(containsBlockMarkers(original)).toBe(true);
    expect(containsBlockMarkers('Plain text without markers')).toBe(false);
    const rebuilt = rebuildMarkedTranslation(original, [
      'Подробности смотрите в нашей',
      'политике конфиденциальности',
      'и',
      'условиях',
      '.',
    ]);
    expect(rebuilt).toBe(
      'Подробности смотрите в нашей ⟦0⟧политике конфиденциальности⟦/0⟧ и ⟦1⟧условиях⟦/1⟧.',
    );
  });
  it('looksUntranslated ловит английский ответ и частично переведённый текст', () => {
    const source =
      'Andela partners with third parties for lawful business purposes, including to analyze data. This includes helping train models. If you opt out, you can still solve challenges.';
    expect(looksUntranslated(source, source)).toBe(true);
    expect(
      looksUntranslated(
        source,
        'Andela partners with third parties for lawful business purposes, including to analyze data. Это включает помощь в обучении моделей. Если вы откажетесь, вы всё равно сможете решать задачи.',
      ),
    ).toBe(true);
    expect(
      looksUntranslated(
        source,
        'Andela сотрудничает с третьими лицами в законных деловых целях, включая анализ данных. Это включает помощь в обучении моделей. Если вы откажетесь, вы всё равно сможете решать задачи.',
      ),
    ).toBe(false);
    expect(looksUntranslated('Open settings', 'Открыть настройки')).toBe(false);
  });
  it('splitSentences режет длинный текст на предложения', () => {
    expect(splitSentences('One sentence here. Another one follows! And a third? Yes.')).toEqual([
      'One sentence here.',
      'Another one follows!',
      'And a third?',
      'Yes.',
    ]);
    expect(splitSentences('No terminator at all')).toEqual(['No terminator at all']);
  });
  it('extractGtxText склеивает сегменты ответа gtx', () => {
    expect(extractGtxText([[['Привет', 'Hello'], [' мир', ' world']]])).toBe('Привет мир');
  });
});
