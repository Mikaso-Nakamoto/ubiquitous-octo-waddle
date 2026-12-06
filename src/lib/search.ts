/**
 * Transcript search predicate.
 *
 * Plain `String.includes` is wrong for short queries: "ии" matches inside
 * inflected word endings («…ситуациИ», «…дистанциИ») and "ai" matches inside
 * "email" / "detail". We require the query to start at a word boundary, which
 * makes "ИИ" match only the token «ИИ» and "субтитр" still match
 * «субтитры / субтитров / субтитрами».
 */
export function createSearchMatcher(rawQuery: string): (text: string | null | undefined) => boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return () => true;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Left boundary: start of string or a non letter/digit char (unicode-aware)
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}`, 'u');
  return (text) => {
    if (!text) return false;
    return re.test(text.toLowerCase());
  };
}
