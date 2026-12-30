// Small string helpers that take linear time on any input. The regular expressions they replace
// (/\/+$/, /<[^>]*>/g) start again at every "/" or "<", which is quadratic on a long run of them.

/** The text without the characters of `chars` at its end: trimEndOf('https://x//', '/') → 'https://x'. */
export function trimEndOf(text, chars) {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}

/**
 * Tags out, each replaced by a space: what /<[^>]*>/g matches, in one pass over the text. One pass
 * is enough: every "<" still there has no ">" after it. Not a sanitiser: never render the result as HTML.
 */
export function stripTags(html) {
  let out = '';
  let at = 0;
  for (;;) {
    const open = html.indexOf('<', at);
    const close = open < 0 ? -1 : html.indexOf('>', open);
    if (close < 0) return out + html.slice(at);
    out += `${html.slice(at, open)} `;
    at = close + 1;
  }
}

/** Compare function for the order sort() has by default: by code unit, the same in every locale. */
export function byCodeUnit(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
