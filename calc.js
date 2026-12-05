/**
 * calc.js – all logik för värkklockan som rena funktioner.
 *
 * Inga DOM-beroenden och ingen inbyggd klocka: aktuell tid (`now`, epoch ms)
 * skickas alltid in som argument. Det gör allt testbart och låter testläget
 * köra med en klocka som går 10× fortare.
 *
 * En värk: { id: string, start: number, end: number | null }
 * end === null betyder att värken pågår. Bara den senaste värken kan pågå.
 *
 * Ingen funktion ändrar sina indata – listor och objekt kopieras.
 */

// ---------------------------------------------------------------------------
// Konstanter
// ---------------------------------------------------------------------------

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;

/** Intervall längre än detta räknas som paus och nollställer serien. */
export const PAUSE_MS = 20 * MINUTE;
/** Typiskt intervall = medianen av så här många senaste giltiga intervall. */
export const WINDOW_SIZE = 4;
/** Minsta antal giltiga intervall för förutsägelse (= 3 värkar). */
export const MIN_INTERVALS = 2;
/** Jämna värkar: alla intervall i fönstret ligger inom ±20 % av medianen. */
export const REGULAR_TOLERANCE = 0.2;
/** "Dröjer" när väntad start passerats med mer än 30 % av typiskt intervall. */
export const LATE_FACTOR = 0.3;
/** Sammanfattningen gäller de senaste 60 minuterna. */
export const SUMMARY_WINDOW_MS = 60 * MINUTE;
/** Förvarning före väntad värk, i sekunder. */
export const LEAD_MIN_S = 0;
export const LEAD_MAX_S = 60;
export const LEAD_DEFAULT_S = 30;
/** Testläget: tiden går så här många gånger fortare. */
export const TEST_SPEED = 10;

/** Liten marginal för flyttalsjämförelser (ms). */
const EPS = 1e-6;

// ---------------------------------------------------------------------------
// Grundfunktioner
// ---------------------------------------------------------------------------

const lastOf = (arr) => (arr.length ? arr[arr.length - 1] : null);

/** Ny lista sorterad på start (äldst först). Tål null/undefined. */
export function sortByStart(list) {
  return [...(list ?? [])].sort((a, b) => a.start - b.start);
}

/** Längd = end − start, eller null om värken pågår. */
export function duration(c) {
  return c && c.end != null ? c.end - c.start : null;
}

export function isOngoing(c) {
  return !!c && c.end == null;
}

export function median(nums) {
  if (!nums || nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function mean(nums) {
  if (!nums || nums.length === 0) return null;
  return nums.reduce((sum, x) => sum + x, 0) / nums.length;
}

export function isPause(intervalMs) {
  return intervalMs > PAUSE_MS;
}

// ---------------------------------------------------------------------------
// Intervall
// ---------------------------------------------------------------------------

/**
 * Alla intervall, alltid från start till start.
 * @returns {{fromId, toId, from, to, ms, pause}[]}
 */
export function intervals(list) {
  const s = sortByStart(list);
  const out = [];
  for (let i = 1; i < s.length; i++) {
    const ms = s[i].start - s[i - 1].start;
    out.push({
      fromId: s[i - 1].id,
      toId: s[i].id,
      from: s[i - 1].start,
      to: s[i].start,
      ms,
      pause: isPause(ms),
    });
  }
  return out;
}

/**
 * Intervallen i den nuvarande serien: alla efter den senaste pausen.
 * En paus nollställer alltså förutsägelsen.
 */
export function seriesIntervals(list) {
  const all = intervals(list);
  let lastPause = -1;
  all.forEach((iv, i) => {
    if (iv.pause) lastPause = i;
  });
  return all.slice(lastPause + 1);
}

/** Medianen av de senaste (upp till) WINDOW_SIZE intervallen, i ms. */
export function typicalInterval(intervalMs) {
  return median(intervalMs.slice(-WINDOW_SIZE));
}

/** Jämna = alla intervall inom ±20 % av medianen (gränsen inräknad). */
export function isRegular(intervalMs, typical = median(intervalMs)) {
  if (!intervalMs || intervalMs.length === 0 || typical == null) return false;
  const tol = typical * REGULAR_TOLERANCE + EPS;
  return intervalMs.every((x) => Math.abs(x - typical) <= tol);
}

/**
 * Underlaget för förutsägelse, oberoende av aktuell tid.
 */
export function analyze(list) {
  const sorted = sortByStart(list);
  const last = lastOf(sorted);
  const series = seriesIntervals(sorted);
  const window = series.slice(-WINDOW_SIZE).map((iv) => iv.ms);
  const typical = median(window);
  const enough = window.length >= MIN_INTERVALS;
  const regular = enough && isRegular(window, typical);
  return { sorted, last, series, window, typical, enough, regular };
}

// ---------------------------------------------------------------------------
// Status / skärmläge
// ---------------------------------------------------------------------------

/** Förvarning i sekunder, avrundad och begränsad till 0–60. Ogiltigt → 30. */
export function clampLead(seconds) {
  const n = Number(seconds);
  if (seconds === null || seconds === '' || !Number.isFinite(n)) return LEAD_DEFAULT_S;
  return Math.min(LEAD_MAX_S, Math.max(LEAD_MIN_S, Math.round(n)));
}

/**
 * Vilket läge appen ska visa just nu.
 *
 * mode:
 *  - 'idle'      Ingen förutsägelse. reason: 'empty' | 'few' | 'pause'.
 *                needed = hur många värkar till som krävs.
 *  - 'ongoing'   En värk pågår. current, elapsed.
 *  - 'countdown' Jämna värkar, nedräkning till "Ta masken". msToWarn.
 *  - 'warn'      Dags: "Ta masken nu".
 *  - 'late'      Väntad start passerad med mer än 30 % – "Värken dröjer".
 *  - 'irregular' Ojämna värkar – ingen nedräkning, "Ta masken vid första känningen".
 *
 * Förutsägelselägena har även: typical, expected, warnAt, lateAt, basedOnId.
 *
 * @param {Array} list    värkar
 * @param {number} now    aktuell tid (epoch ms)
 * @param {number} leadMs förvarning i ms (0–60 000)
 */
export function getStatus(list, now, leadMs = LEAD_DEFAULT_S * SECOND) {
  const lead = Number.isFinite(leadMs)
    ? Math.min(LEAD_MAX_S * SECOND, Math.max(LEAD_MIN_S * SECOND, leadMs))
    : LEAD_DEFAULT_S * SECOND;

  const a = analyze(list);
  const { last } = a;
  const base = { typical: a.typical, regular: a.regular, intervalCount: a.window.length };

  if (!last) {
    return { mode: 'idle', reason: 'empty', needed: MIN_INTERVALS + 1, ...base };
  }
  if (last.end == null) {
    return { mode: 'ongoing', current: last, elapsed: Math.max(0, now - last.start), ...base };
  }
  if (isPause(now - last.start)) {
    // Nästa värk blir början på en ny serie.
    return { mode: 'idle', reason: 'pause', needed: MIN_INTERVALS + 1, ...base };
  }
  if (!a.enough) {
    return { mode: 'idle', reason: 'few', needed: MIN_INTERVALS - a.series.length, ...base };
  }

  const expected = Math.round(last.start + a.typical);
  const warnAt = expected - lead;
  const lateAt = expected + Math.round(a.typical * LATE_FACTOR);
  const prediction = {
    ...base,
    basedOnId: last.id,
    lastStart: last.start,
    expected,
    warnAt,
    lateAt,
    leadMs: lead,
    msToExpected: expected - now,
  };

  if (!a.regular) return { mode: 'irregular', ...prediction };
  if (now > lateAt) return { mode: 'late', ...prediction };
  if (now >= warnAt) return { mode: 'warn', ...prediction };
  return { mode: 'countdown', ...prediction, msToWarn: warnAt - now };
}

/**
 * Ska ljud/vibration spelas nu? Bara en gång per värk: nyckeln är id för
 * värken som förutsägelsen bygger på. Spara `status.basedOnId` som
 * `lastFiredKey` när varningen har spelats.
 */
export function shouldFireWarning(status, lastFiredKey) {
  return (
    !!status &&
    status.mode === 'warn' &&
    status.basedOnId != null &&
    status.basedOnId !== lastFiredKey
  );
}

// ---------------------------------------------------------------------------
// Jämnhet i följd och sammanfattning
// ---------------------------------------------------------------------------

/**
 * Hur länge värkarna varit jämna i följd. Räknas bakåt från senaste
 * intervallet så länge varje intervall ligger inom ±20 % av nuvarande
 * typiska intervall. Stannar vid paus. Är värkarna ojämna nu → 0.
 *
 * @returns {{ms: number, intervals: number, since: number|null}}
 *   ms = från starten av första värken i följden till senaste värkens start.
 */
export function regularRun(list) {
  const a = analyze(list);
  if (!a.regular) return { ms: 0, intervals: 0, since: null };
  const tol = a.typical * REGULAR_TOLERANCE + EPS;
  const ivs = a.series; // redan bara efter senaste pausen
  let i = ivs.length - 1;
  while (i >= 0 && Math.abs(ivs[i].ms - a.typical) <= tol) i--;
  const first = ivs[i + 1];
  const latest = lastOf(ivs);
  return { ms: latest.to - first.from, intervals: ivs.length - 1 - i, since: first.from };
}

/**
 * Sammanfattning för de senaste 60 minuterna.
 * Snittintervall räknas på värkarna inom fönstret (pauser ingår inte).
 * Snittlängd räknar bara avslutade värkar.
 * regularity: 'regular' | 'irregular' | 'unknown' (för få värkar eller paus).
 */
export function summary(list, now, windowMs = SUMMARY_WINDOW_MS) {
  const sorted = sortByStart(list);
  const from = now - windowMs;
  const recent = sorted.filter((c) => c.start >= from && c.start <= now);
  const ivs = intervals(recent)
    .filter((iv) => !iv.pause)
    .map((iv) => iv.ms);
  const durs = recent.map(duration).filter((d) => d != null);

  const last = lastOf(sorted);
  const a = analyze(sorted);
  const stale = !last || isPause(now - last.start);

  let regularity = 'unknown';
  let regularFor = 0;
  if (!stale && a.enough) {
    regularity = a.regular ? 'regular' : 'irregular';
    regularFor = a.regular ? regularRun(sorted).ms : 0;
  }

  return {
    windowMs,
    count: recent.length,
    avgInterval: mean(ivs),
    avgDuration: mean(durs),
    typical: a.typical,
    regularity,
    regularFor,
    lastStart: last ? last.start : null,
    ongoing: isOngoing(last),
    ongoingFor: isOngoing(last) ? Math.max(0, now - last.start) : null,
  };
}

/** Kort text att läsa upp när man ringer förlossningen. */
export function summaryText(list, now, windowMs = SUMMARY_WINDOW_MS) {
  const s = summary(list, now, windowMs);
  const mins = Math.round(windowMs / MINUTE);
  const lines = [];

  if (s.count === 0) {
    lines.push(`Inga värkar loggade de senaste ${mins} min.`);
  } else {
    lines.push(`Värkar senaste ${mins} min: ${s.count} st`);
    if (s.avgInterval != null) {
      lines.push(`Snittintervall: ${formatDuration(s.avgInterval)} (start till start)`);
    }
    if (s.avgDuration != null) lines.push(`Snittlängd: ${formatDuration(s.avgDuration)}`);
  }

  if (s.regularity === 'regular') {
    lines.push(`Jämna i följd: ${formatDuration(s.regularFor)}`);
  } else if (s.regularity === 'irregular') {
    lines.push('Värkarna är ojämna just nu');
  } else if (s.count > 0) {
    lines.push('För få värkar i följd för att bedöma jämnhet');
  }

  if (s.ongoing) {
    lines.push(`En värk pågår just nu (sedan ${formatMinSec(s.ongoingFor)})`);
  } else if (s.lastStart != null) {
    lines.push(`Senaste värken började kl. ${formatClock(s.lastStart)}`);
  }
  return lines.join('\n');
}

/** Rader till loggvyn, nyast först, med längd, intervall och paus-flagga. */
export function logRows(list) {
  const s = sortByStart(list);
  return s
    .map((c, i) => {
      const interval = i > 0 ? c.start - s[i - 1].start : null;
      return {
        id: c.id,
        start: c.start,
        end: c.end,
        duration: duration(c),
        interval,
        pause: interval != null && isPause(interval),
      };
    })
    .reverse();
}

// ---------------------------------------------------------------------------
// Ändra i loggen (returnerar alltid nya listor)
// ---------------------------------------------------------------------------

/** "Värken börjar". Gör inget om en värk redan pågår. */
export function startContraction(list, now, id) {
  const s = sortByStart(list);
  const last = lastOf(s);
  if (last && last.end == null) return list;
  // Skydd mot klockstrul: en ny värk kan inte börja innan den förra slutade.
  const start = last ? Math.max(now, last.end) : now;
  return [...s, { id, start, end: null }];
}

/** "Värken slutar". Gör inget om ingen värk pågår. */
export function endContraction(list, now) {
  const s = sortByStart(list);
  const last = lastOf(s);
  if (!last || last.end != null) return list;
  return s.map((c) => (c === last ? { ...c, end: Math.max(now, c.start) } : c));
}

/**
 * Vad "Ångra senaste" skulle ångra: 'start' (tar bort pågående värk),
 * 'end' (gör senaste värken pågående igen) eller null.
 */
export function describeUndo(list) {
  const last = lastOf(sortByStart(list));
  if (!last) return null;
  return last.end == null ? 'start' : 'end';
}

/** Ångra senaste tryck. */
export function undoLast(list) {
  const s = sortByStart(list);
  const last = lastOf(s);
  if (!last) return s;
  if (last.end == null) return s.slice(0, -1);
  return s.map((c) => (c === last ? { ...c, end: null } : c));
}

export function updateContraction(list, id, changes) {
  return sortByStart(
    (list ?? []).map((c) =>
      c.id === id
        ? {
            ...c,
            ...('start' in changes ? { start: changes.start } : {}),
            ...('end' in changes ? { end: changes.end } : {}),
          }
        : c,
    ),
  );
}

export function removeContraction(list, id) {
  return sortByStart((list ?? []).filter((c) => c.id !== id));
}

/**
 * Kontrollera en redigerad värk mot resten av loggen.
 * @returns {string[]} felmeddelanden på svenska (tom lista = ok)
 */
export function validateContraction(c, list, now) {
  const errors = [];
  if (!c || !Number.isFinite(c.start)) return ['Ogiltig starttid.'];
  if (c.end != null && !Number.isFinite(c.end)) return ['Ogiltig sluttid.'];

  if (c.start > now) errors.push('Starten kan inte ligga i framtiden.');
  if (c.end != null && c.end > now) errors.push('Slutet kan inte ligga i framtiden.');
  if (c.end != null && c.end <= c.start) errors.push('Slutet måste vara efter starten.');

  const others = (list ?? []).filter((o) => o.id !== c.id);
  if (c.end == null && others.some((o) => o.start >= c.start)) {
    errors.push('Bara den senaste värken kan pågå.');
  } else {
    const cEnd = c.end ?? Infinity;
    if (others.some((o) => c.start < (o.end ?? Infinity) && o.start < cEnd)) {
      errors.push('Tiden överlappar en annan värk.');
    }
  }
  return errors;
}

/**
 * Städa data från localStorage: tar bort trasiga poster och dubbletter,
 * sorterar, och låter bara den senaste värken vara pågående.
 */
export function sanitizeContractions(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const ok = [];
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue;
    if (typeof c.id !== 'string' || !c.id || seen.has(c.id)) continue;
    if (!Number.isFinite(c.start)) continue;
    const end = c.end ?? null;
    if (end !== null && !(Number.isFinite(end) && end >= c.start)) continue;
    seen.add(c.id);
    ok.push({ id: c.id, start: c.start, end });
  }
  const sorted = sortByStart(ok);
  return sorted.filter((c, i) => c.end !== null || i === sorted.length - 1);
}

// ---------------------------------------------------------------------------
// Testläge
// ---------------------------------------------------------------------------

/**
 * Simulerad tid. anchor = { real, sim }: verklig och simulerad tid när
 * testläget startade. Från dess går simulerad tid `speed` gånger fortare.
 */
export function scaledNow(realNow, anchor, speed = TEST_SPEED) {
  return anchor.sim + (realNow - anchor.real) * speed;
}

/** Liten deterministisk slumpgenerator (mulberry32). */
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Jämna låtsasvärkar som slutar före `now`, så att förutsägelsen syns direkt.
 * Med standardvärdena väntas nästa värk om ca 2 min (12 s i 10× tempo).
 * Variationen på ±8 % håller dem alltid inom ±20 %-gränsen.
 */
export function makeDemoContractions(now, opts = {}) {
  const {
    count = 5,
    intervalMs = 5 * MINUTE,
    durationMs = 60 * SECOND,
    jitter = 0.08,
    seed = 42,
    idPrefix = 'demo-',
    lastStartAgo = Math.round(intervalMs * 0.6),
  } = opts;
  const rand = seededRandom(seed);
  const vary = (x) => Math.round(x * (1 + (rand() * 2 - 1) * jitter));
  const out = [];
  let start = now - lastStartAgo;
  for (let i = 0; i < count; i++) {
    out.unshift({ id: `${idPrefix}${count - i}`, start, end: Math.min(start + vary(durationMs), now) });
    start -= vary(intervalMs);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Formatering
// ---------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * "m:ss" (eller "h:mm:ss"). rounding: 'floor' för förfluten tid,
 * 'ceil' för nedräkning (visar 0:01 ända tills tiden är ute).
 */
export function formatMinSec(ms, rounding = 'floor') {
  const r = rounding === 'ceil' ? Math.ceil : rounding === 'round' ? Math.round : Math.floor;
  const total = Math.max(0, r((ms ?? 0) / SECOND));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
}

/** Läsbar längd: "45 s", "5 min 10 s", "1 tim 5 min". */
export function formatDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '–';
  const total = Math.max(0, Math.round(ms / SECOND));
  if (total < 60) return `${total} s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m ? `${h} tim ${m} min` : `${h} tim`;
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** Klockslag "HH:MM" (eller "HH:MM:SS") i lokal tid. */
export function formatClock(epochMs, withSeconds = false) {
  const d = new Date(epochMs);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return withSeconds ? `${hm}:${pad2(d.getSeconds())}` : hm;
}

/** "14:05" eller "14:05:30" → { h, m, s }. Ogiltigt → null. */
export function parseClock(str) {
  const match = /^\s*(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*$/.exec(String(str ?? ''));
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3] ?? 0);
  if (h > 23 || m > 59 || s > 59) return null;
  return { h, m, s };
}

/**
 * Klockslag i lokal tid → epoch ms på det dygn som ligger närmast
 * `referenceMs`. Gör att man kan ändra en tid utan datum, även över midnatt.
 */
export function resolveClockTime(h, m, s, referenceMs) {
  const ref = new Date(referenceMs);
  let best = null;
  for (const offset of [-1, 0, 1]) {
    const t = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + offset, h, m, s).getTime();
    if (best === null || Math.abs(t - referenceMs) < Math.abs(best - referenceMs)) best = t;
  }
  return best;
}
