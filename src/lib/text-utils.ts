const LATIN_RE = /[A-Za-z]/g;
const CYRILLIC_RE = /[\u0400-\u04FF]/g;

function countMatches(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

/**
 * Имена собственные, которые переводчик уродует, если текст — только они
 * (кнопки языков программирования в футерах, бренды): Dart → «Дротик».
 * Срабатывает только когда весь фрагмент — ровно этот термин.
 */
const PROTECTED_TERMS = new Set([
  'c', 'c++', 'c#', 'f#', 'dart', 'go', 'haskell', 'java', 'javascript',
  'typescript', 'kotlin', 'lua', 'php', 'python', 'r', 'ruby', 'rust',
  'scala', 'swift', 'perl', 'sql', 'html', 'css', 'objective-c',
  'github', 'gitlab', 'bitbucket', 'docker', 'kubernetes', 'linux',
  'windows', 'macos', 'android', 'ios', 'codewars', 'zen', 'firefox',
  'solidity', 'Claude', 'Anthropic',
]);

export function isProtectedTerm(raw: string): boolean {
  const normalized = raw.trim().toLowerCase().replace(/[.!:]+$/, '');
  return PROTECTED_TERMS.has(normalized);
}

/**
 * Стоит ли переводить этот текстовый узел.
 * Отсекаем: пустое, цифры/символы, URL и e-mail сами по себе, уже-русский текст,
 * одиночные буквы и чисто-технические строки вида `v1.2.3` / `EN`.
 */
export function shouldTranslateText(raw: string): boolean {
  const text = raw.trim();
  if (isProtectedTerm(text)) return false;
  if (text.length < 3) return false;

  const latin = countMatches(text, LATIN_RE);
  if (latin < 3) return false;

  const cyrillic = countMatches(text, CYRILLIC_RE);
  // Уже преимущественно русский — не трогаем (защита от повторного перевода)
  if (cyrillic > 0 && cyrillic >= latin) return false;

  // Голый URL / e-mail / путь — переводить нечего
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(text)) return false;
  if (/^\S+@\S+\.\S+$/.test(text)) return false;

  // Должна быть хотя бы одна пара букв подряд (слово, а не аббревиатура из 1-2 симв.)
  if (!/[A-Za-z]{3,}/.test(text)) return false;

  return true;
}

/**
 * Похоже ли, что текст страницы — английский (для автоперевода при открытии).
 * true — почти наверняка английский, false — почти наверняка нет, null — непонятно.
 */
export function looksLikeEnglishText(sample: string): boolean | null {
  const latin = countMatches(sample, LATIN_RE);
  const cyrillic = countMatches(sample, CYRILLIC_RE);
  if (latin >= 120 && latin > cyrillic * 4) return true;
  if (cyrillic >= 60 && cyrillic >= latin) return false;
  return null;
}

/** Разделить ведущие/замыкающие пробелы и «ядро», чтобы при замене не ломать вёрстку. */
export function splitPreservingWhitespace(text: string): {
  prefix: string;
  core: string;
  suffix: string;
} {
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!match) return { prefix: '', core: text, suffix: '' };
  return { prefix: match[1], core: match[2], suffix: match[3] };
}

/** Компактный ключ для кэша переводов (FNV-1a), сам текст в ключе не храним целиком в логах. */
export function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}
