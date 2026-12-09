import { describe, expect, it } from 'vitest';
import { mergeSettings } from '../src/lib/storage';

describe('mergeSettings: translationTarget', () => {
  it('defaults to Russian when nothing is stored', () => {
    expect(mergeSettings(undefined).translationTarget).toBe('ru');
    expect(mergeSettings(null).translationTarget).toBe('ru');
    expect(mergeSettings({}).translationTarget).toBe('ru');
  });

  it('keeps supported targets', () => {
    expect(mergeSettings({ translationTarget: 'uk' }).translationTarget).toBe('uk');
    expect(mergeSettings({ translationTarget: 'be' }).translationTarget).toBe('be');
    expect(mergeSettings({ translationTarget: 'ru' }).translationTarget).toBe('ru');
  });

  it('falls back to Russian for unknown targets', () => {
    expect(mergeSettings({ translationTarget: 'fr' }).translationTarget).toBe('ru');
    expect(mergeSettings({ translationTarget: '' }).translationTarget).toBe('ru');
    expect(mergeSettings({ translationTarget: 42 }).translationTarget).toBe('ru');
  });
});
