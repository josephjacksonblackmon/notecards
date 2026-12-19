// Quiz logic: grading typed answers and building multiple-choice questions. No DOM here.

// Lowercase, collapse spaces, drop punctuation; keep accents unless asked not to.
function normalize(s, { accents = true } = {}) {
  let t = String(s ?? '').normalize('NFC').toLowerCase();
  if (!accents) t = t.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function editDistance(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// How many typos to forgive, by answer length.
const allowedTypos = (len) => (len < 4 ? 0 : len < 9 ? 1 : len < 16 ? 2 : 3);

// Grades a typed answer against the expected text.
// Returns { correct, kind, note } where kind is 'exact' | 'accents' | 'typo' | 'wrong' | 'blank'.
export function grade(typed, expected) {
  const t = normalize(typed), e = normalize(expected);
  if (!t) return { correct: false, kind: 'blank', note: '' };
  if (t === e) return { correct: true, kind: 'exact', note: '' };
  const ta = normalize(typed, { accents: false }), ea = normalize(expected, { accents: false });
  if (ta === ea) return { correct: true, kind: 'accents', note: 'Correct, but check the accents.' };
  if (editDistance(ta, ea) <= allowedTypos(ea.length)) return { correct: true, kind: 'typo', note: 'Close enough. Check the spelling.' };
  return { correct: false, kind: 'wrong', note: '' };
}

// Cards usable in a quiz: both sides filled in.
export const quizzable = (cards) => cards.filter((c) => normalize(c.front) && normalize(c.back));

// Distinct answers available (multiple choice needs at least 2).
export function distinctAnswers(cards, answerSide = 'back') {
  return new Set(quizzable(cards).map((c) => normalize(c[answerSide]))).size;
}

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Up to 4 options: the right answer plus wrong answers taken from other cards in the set.
export function choicesFor(card, cards, answerSide = 'back', max = 4) {
  const right = card[answerSide];
  const seen = new Set([normalize(right)]);
  const wrong = [];
  for (const c of shuffle(quizzable(cards))) {
    const k = normalize(c[answerSide]);
    if (seen.has(k)) continue;
    seen.add(k);
    wrong.push(c[answerSide]);
    if (wrong.length === max - 1) break;
  }
  return shuffle([{ text: right, correct: true }, ...wrong.map((text) => ({ text, correct: false }))]);
}

export { shuffle };
