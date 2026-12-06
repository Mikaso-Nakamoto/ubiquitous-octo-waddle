import { describe, expect, it } from 'vitest';
import { createSearchMatcher } from '../src/lib/search';

const m = (q: string) => createSearchMatcher(q);

describe('createSearchMatcher', () => {
  it('empty query matches everything', () => {
    expect(m('')('anything')).toBe(true);
    expect(m('   ')('anything')).toBe(true);
  });

  it('matches the exact token «ИИ» and nothing else', () => {
    const match = m('ИИ');
    expect(match('Вы просите ИИ написать текст')).toBe(true);
    expect(match('Помогает ли ИИ заканчивать работу?')).toBe(true);
    // Inflected word endings must NOT match:
    expect(match('Представьте гонку, в которой один из бегунов празднует достижение половины дистанции.')).toBe(false);
    expect(match('получить сообщение, которое будет точным, соответствующим ситуации и')).toBe(false);
  });

  it('English alias behaves the same', () => {
    const match = m('ai');
    expect(match("Recognize that AI isn't just a tool.")).toBe(true);
    expect(match('Send me an email please.')).toBe(false);
    expect(match('detail by detail.')).toBe(false);
  });

  it('prefix search supports stemming', () => {
    const match = m('субтитр');
    expect(match('Включаем субтитры')).toBe(true);
    expect(match('нет субтитров и субтитрами тут')).toBe(true);
    expect(match('субтропики')).toBe(false); // different stem
    expect(match('надсубтитры')).toBe(false); // must not match mid-word
  });

  it('is case-insensitive on both sides', () => {
    expect(m('YouTube')('смотрю youtube сейчас')).toBe(true);
  });

  it('query with regex chars is treated literally', () => {
    const match = m('c++');
    expect(match('C++ is not for everyone')).toBe(true);
    expect(match('caa')).toBe(false);
  });
});
