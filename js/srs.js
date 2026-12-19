// Spaced repetition scheduling (SM-2 style, like Anki's classic algorithm).
//
// Each card's progress: { reps, interval (days), ease, due (ms timestamp), lapses, lastReviewed }.
// A card with no progress yet is "new". Ratings:
//   again: didn't know it   -> back in this session, interval resets, ease drops
//   hard:  knew it, barely  -> small step, ease drops a little
//   good:  knew it          -> normal step (1 day, 3 days, then interval × ease)
//   easy:  knew it cold     -> bigger step, ease rises

export const RATINGS = ['again', 'hard', 'good', 'easy'];
export const NEW_PER_SESSION = 20;
const DAY = 24 * 60 * 60 * 1000;
const MIN_EASE = 1.3;
const AGAIN_DELAY_MS = 60 * 1000; // "again" cards come back about a minute later in the session

export const newProgress = () => ({ reps: 0, interval: 0, ease: 2.5, due: 0, lapses: 0, lastReviewed: null });

// Due at the start of the day `days` from now, so a card reviewed late at night isn't due "late" tomorrow.
function dueInDays(now, days) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

export function schedule(progress, rating, now = Date.now()) {
  const p = { ...newProgress(), ...progress };
  let { reps, interval, ease, lapses } = p;
  if (rating === 'again') {
    if (reps > 0) lapses += 1;
    return { ...p, reps: 0, interval: 0, ease: Math.max(MIN_EASE, ease - 0.2), lapses, due: now + AGAIN_DELAY_MS, lastReviewed: now };
  }
  if (rating === 'hard') {
    interval = reps === 0 ? 1 : Math.max(interval + 1, Math.round(interval * 1.2));
    ease = Math.max(MIN_EASE, ease - 0.15);
  } else if (rating === 'good') {
    interval = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(interval + 1, Math.round(interval * ease));
  } else if (rating === 'easy') {
    interval = reps === 0 ? 4 : Math.max(interval + 2, Math.round(interval * ease * 1.3));
    ease += 0.15;
  } else {
    throw new Error(`Unknown rating: ${rating}`);
  }
  interval = Math.min(interval, 3650);
  return { ...p, reps: reps + 1, interval, ease: Math.round(ease * 100) / 100, lapses, due: dueInDays(now, interval), lastReviewed: now };
}

export const isNew = (progress) => !progress || !progress.lastReviewed;
export const isDue = (progress, now = Date.now()) => !isNew(progress) && progress.due <= now;

// "1m", "1d", "3d", "2w", "4mo", "1.2y": shown on the rating buttons.
export function formatInterval(next, now = Date.now()) {
  const ms = next.due - now;
  if (ms < 60 * 60 * 1000) return `${Math.max(1, Math.round(ms / 60000))}m`;
  const days = next.interval;
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.round(days / 7)}w`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${Math.round((days / 365) * 10) / 10}y`;
}

// Which cards to review now: everything due (most overdue first), then up to NEW_PER_SESSION new ones.
export function buildQueue(cards, progressById, now = Date.now()) {
  const due = cards.filter((c) => isDue(progressById.get(c.id), now))
    .sort((a, b) => progressById.get(a.id).due - progressById.get(b.id).due);
  const fresh = cards.filter((c) => isNew(progressById.get(c.id))).slice(0, NEW_PER_SESSION);
  return [...due, ...fresh];
}

// Fisher–Yates: every order equally likely.
export function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
