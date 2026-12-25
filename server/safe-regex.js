// User-written regex filters run on every stream, so a "catastrophic" pattern
// could freeze the server. JS has no regex timeout and RE2 needs a native
// build, so patterns are limited to a safe subset instead:
//   - at most 120 characters
//   - no backreferences or lookbehind
//   - no quantifier applied to a group that itself contains a quantifier ((a+)+, (a|b*)*)
// Matching is always case-insensitive and is done on the release name only.

export class RegexError extends Error {}

export function compileSafeRegex(src) {
  const s = String(src || '').trim();
  if (!s) return null;
  if (s.length > 120) throw new RegexError('Regex too long (max 120 characters)');
  if (/\\[1-9]|\\k</.test(s)) throw new RegexError('Backreferences are not allowed');
  if (/\(\?<[=!]/.test(s)) throw new RegexError('Lookbehind is not allowed');
  // Nested quantifier or quantified alternation: (a+)+, (a|b*)*, (a|aa)+.
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '[') {
      const end = s.indexOf(']', i + 1);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (c === '(') stack.push({ quant: false, alt: false });
    else if (c === '|') {
      if (stack.length) stack[stack.length - 1].alt = true;
    } else if (c === ')') {
      const g = stack.pop();
      const next = s[i + 1];
      const isQuant = next === '+' || next === '*' || next === '{';
      if (g && (g.quant || g.alt) && isQuant) {
        throw new RegexError('Nested repetition or quantified alternation like (a+)+ or (a|aa)+ is not allowed');
      }
      if (g && stack.length) {
        if (g.quant || isQuant) stack[stack.length - 1].quant = true;
        if (g.alt) stack[stack.length - 1].alt = true;
      }
    } else if ((c === '+' || c === '*' || c === '{') && stack.length) {
      stack[stack.length - 1].quant = true;
    }
  }
  try {
    return new RegExp(s, 'i');
  } catch (err) {
    throw new RegexError(`Invalid regex: ${err.message}`);
  }
}
