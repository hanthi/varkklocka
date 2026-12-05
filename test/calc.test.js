import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../calc.js';

const { MINUTE: MIN, SECOND: SEC } = C;
const T0 = Date.UTC(2026, 11, 5, 1, 0, 0);

/** Tid i minuter efter T0. */
const at = (min) => T0 + Math.round(min * MIN);

/**
 * Bygg värkar från starttider i minuter efter T0.
 * durS: längd i sekunder (tal eller lista); null = pågående.
 */
function mk(startsMin, durS = 60) {
  return startsMin.map((m, i) => {
    const start = at(m);
    const d = Array.isArray(durS) ? durS[i] : durS;
    return { id: `v${i + 1}`, start, end: d == null ? null : start + d * SEC };
  });
}

/** Frys djupt så att vi märker om någon funktion ändrar indata. */
const freeze = (list) => Object.freeze(list.map((c) => Object.freeze({ ...c })));

/**
 * Simulera appens tick-loop: kör getStatus var `stepMs` och spela varningen
 * när shouldFireWarning säger ja. Returnerar tidpunkterna då den spelades.
 */
function simulateTicks(list, from, to, leadMs, stepMs = 100) {
  let lastKey = null;
  const fired = [];
  for (let t = from; t <= to; t += stepMs) {
    const st = C.getStatus(list, t, leadMs);
    if (C.shouldFireWarning(st, lastKey)) {
      fired.push(t);
      lastKey = st.basedOnId;
    }
  }
  return fired;
}

// ---------------------------------------------------------------------------

describe('tom logg', () => {
  test('inga intervall, ingen förutsägelse', () => {
    assert.deepEqual(C.intervals([]), []);
    assert.deepEqual(C.seriesIntervals([]), []);
    const st = C.getStatus([], at(0));
    assert.equal(st.mode, 'idle');
    assert.equal(st.reason, 'empty');
    assert.equal(st.needed, 3);
    assert.equal(st.typical, null);
  });

  test('tål null/undefined', () => {
    assert.equal(C.getStatus(null, at(0)).mode, 'idle');
    assert.equal(C.getStatus(undefined, at(0)).mode, 'idle');
    assert.deepEqual(C.logRows(undefined), []);
  });

  test('sammanfattning och text', () => {
    const s = C.summary([], at(0));
    assert.equal(s.count, 0);
    assert.equal(s.avgInterval, null);
    assert.equal(s.avgDuration, null);
    assert.equal(s.regularity, 'unknown');
    assert.equal(s.regularFor, 0);
    assert.equal(s.lastStart, null);
    assert.match(C.summaryText([], at(0)), /Inga värkar/);
  });

  test('loggoperationer gör inget farligt', () => {
    assert.deepEqual(C.logRows([]), []);
    assert.deepEqual(C.regularRun([]), { ms: 0, intervals: 0, since: null });
    const empty = freeze([]);
    assert.equal(C.endContraction(empty, at(0)), empty);
    assert.deepEqual(C.undoLast(empty), []);
    assert.equal(C.describeUndo(empty), null);
    assert.equal(C.shouldFireWarning(C.getStatus(empty, at(0)), null), false);
  });
});

describe('en enda värk', () => {
  test('avslutad: ingen förutsägelse, två värkar till behövs', () => {
    const list = mk([0]);
    const st = C.getStatus(list, at(2));
    assert.equal(st.mode, 'idle');
    assert.equal(st.reason, 'few');
    assert.equal(st.needed, 2);
    const s = C.summary(list, at(2));
    assert.equal(s.count, 1);
    assert.equal(s.avgInterval, null);
    assert.equal(s.avgDuration, 60 * SEC);
    assert.equal(s.regularity, 'unknown');
    assert.match(C.summaryText(list, at(2)), /För få värkar/);
  });

  test('två värkar: en till behövs', () => {
    const st = C.getStatus(mk([0, 5]), at(6));
    assert.equal(st.mode, 'idle');
    assert.equal(st.needed, 1);
  });

  test('pågående som enda värk', () => {
    const list = mk([0], null);
    const st = C.getStatus(list, at(0.5));
    assert.equal(st.mode, 'ongoing');
    assert.equal(st.elapsed, 30 * SEC);
    assert.equal(st.current.id, 'v1');
  });
});

describe('pågående värk', () => {
  const list = freeze(mk([0, 5, 10], [60, 60, null]));

  test('läge ongoing med tid sedan start', () => {
    const st = C.getStatus(list, at(10) + 42 * SEC);
    assert.equal(st.mode, 'ongoing');
    assert.equal(st.elapsed, 42 * SEC);
    assert.equal(st.current.id, 'v3');
  });

  test('ingen varning medan värken pågår', () => {
    assert.deepEqual(simulateTicks(list, at(10), at(20), 30 * SEC), []);
  });

  test('längd är null, men starten räknas i intervallen', () => {
    assert.equal(C.duration(list[2]), null);
    assert.equal(C.isOngoing(list[2]), true);
    assert.deepEqual(
      C.intervals(list).map((iv) => iv.ms),
      [5 * MIN, 5 * MIN],
    );
  });

  test('snittlängd räknar bara avslutade värkar', () => {
    const s = C.summary(list, at(10.5));
    assert.equal(s.count, 3);
    assert.equal(s.avgDuration, 60 * SEC);
    assert.equal(s.ongoing, true);
    assert.equal(s.ongoingFor, 30 * SEC);
    assert.match(C.summaryText(list, at(10.5)), /pågår just nu \(sedan 0:30\)/);
  });

  test('"Värken börjar" medan en pågår gör inget', () => {
    assert.equal(C.startContraction(list, at(11), 'x'), list);
  });

  test('"Värken slutar" sätter end och ger nedräkning', () => {
    const ended = C.endContraction(list, at(11));
    assert.equal(ended[2].end, at(11));
    assert.equal(list[2].end, null, 'indata ändras inte');
    const st = C.getStatus(ended, at(11));
    assert.equal(st.mode, 'countdown');
    assert.equal(st.expected, at(15));
  });

  test('end kan aldrig hamna före start', () => {
    const ended = C.endContraction(list, at(9));
    assert.equal(ended[2].end, ended[2].start);
  });
});

describe('intervall och typiskt intervall', () => {
  test('intervall räknas från start till start, inte från slut', () => {
    const iv = C.intervals(mk([0, 5], [120, 60]));
    assert.equal(iv[0].ms, 5 * MIN);
    assert.equal(iv[0].fromId, 'v1');
    assert.equal(iv[0].toId, 'v2');
  });

  test('median för udda och jämnt antal', () => {
    assert.equal(C.median([3, 1, 2]), 2);
    assert.equal(C.median([4, 1, 3, 2]), 2.5);
    assert.equal(C.median([]), null);
  });

  test('typiskt intervall = medianen av de 4 senaste', () => {
    // Intervall 10, 5, 5, 5, 5 → fönstret är de fyra sista.
    const st = C.getStatus(mk([0, 10, 15, 20, 25, 30]), at(31));
    assert.equal(st.typical, 5 * MIN);
    assert.equal(st.intervalCount, 4);
  });

  test('färre än 4 intervall används när det inte finns fler', () => {
    // Intervall 4, 5, 6 → median 5.
    const st = C.getStatus(mk([0, 4, 9, 15]), at(16));
    assert.equal(st.typical, 5 * MIN);
    assert.equal(st.intervalCount, 3);
  });

  test('osorterad indata hanteras och ändras inte', () => {
    const list = freeze(mk([0, 5, 10]).reverse());
    const st = C.getStatus(list, at(11));
    assert.equal(st.mode, 'countdown');
    assert.equal(st.expected, at(15));
    assert.equal(list[0].id, 'v3');
  });
});

describe('pauser', () => {
  test('exakt 20 min är inte paus, 20 min + 1 ms är paus', () => {
    assert.equal(C.isPause(20 * MIN), false);
    assert.equal(C.isPause(20 * MIN + 1), true);
  });

  test('paus nollställer serien', () => {
    // 0, 5, 10, [paus 30 min], 40, 45
    const list = mk([0, 5, 10, 40, 45]);
    assert.deepEqual(
      C.seriesIntervals(list).map((iv) => iv.ms),
      [5 * MIN],
    );
    const st = C.getStatus(list, at(46));
    assert.equal(st.mode, 'idle');
    assert.equal(st.reason, 'few');
    assert.equal(st.needed, 1);
  });

  test('förutsägelse igen efter 3 värkar efter pausen', () => {
    const st = C.getStatus(mk([0, 5, 10, 40, 45, 50]), at(51));
    assert.equal(st.mode, 'countdown');
    assert.equal(st.typical, 5 * MIN);
    assert.equal(st.intervalCount, 2);
    assert.equal(st.expected, at(55));
  });

  test('pausintervall ingår inte i snittintervallet', () => {
    // Intervall 5, 5, 30 (paus), 5, 5 → snitt 5 min.
    const s = C.summary(mk([0, 5, 10, 40, 45, 50]), at(51));
    assert.equal(s.count, 6);
    assert.equal(s.avgInterval, 5 * MIN);
  });

  test('över 20 min utan ny värk → tillbaka till startläget', () => {
    const list = mk([0, 5, 10]);
    assert.equal(C.getStatus(list, at(30)).mode, 'late');
    const st = C.getStatus(list, at(30) + 1);
    assert.equal(st.mode, 'idle');
    assert.equal(st.reason, 'pause');
    assert.equal(st.needed, 3);
  });

  test('jämna i följd stannar vid paus', () => {
    const run = C.regularRun(mk([0, 5, 10, 40, 45, 50]));
    assert.equal(run.intervals, 2);
    assert.equal(run.ms, 10 * MIN);
    assert.equal(run.since, at(40));
  });

  test('loggrader markerar pauser', () => {
    const rows = C.logRows(mk([0, 5, 40]));
    assert.equal(rows[0].id, 'v3', 'nyast först');
    assert.equal(rows[0].interval, 35 * MIN);
    assert.equal(rows[0].pause, true);
    assert.equal(rows[1].pause, false);
    assert.equal(rows[2].interval, null);
    assert.equal(rows[2].duration, 60 * SEC);
  });
});

describe('jämnhet', () => {
  test('ojämna intervall → irregular, ingen nedräkning', () => {
    // Intervall 5, 2, 8 → median 5, 2 och 8 ligger utanför ±20 %.
    const list = mk([0, 5, 7, 15]);
    const st = C.getStatus(list, at(16));
    assert.equal(st.mode, 'irregular');
    assert.equal(st.regular, false);
    assert.equal(st.msToWarn, undefined);
  });

  test('ojämna värkar ger aldrig varning', () => {
    const list = mk([0, 5, 7, 15]);
    assert.deepEqual(simulateTicks(list, at(16), at(30), 30 * SEC), []);
  });

  test('gränsen ±20 % räknas som jämn', () => {
    // Intervall 4, 5, 6 → median 5, båda ytterlägena exakt 20 %.
    assert.equal(C.getStatus(mk([0, 4, 9, 15]), at(16)).mode, 'countdown');
  });

  test('strax utanför ±20 % är ojämn', () => {
    // Intervall 3:59, 5:00, 6:00 → median 5:00, 3:59 ligger 20,3 % under.
    const list = mk([0, 239 / 60, 539 / 60, 899 / 60]);
    assert.deepEqual(
      C.intervals(list).map((iv) => iv.ms / SEC),
      [239, 300, 360],
    );
    assert.equal(C.getStatus(list, at(16)).mode, 'irregular');
  });

  test('gammalt avvikande intervall faller ur fönstret', () => {
    // Intervall 2, 5, 5, 5, 5 → fönstret 5, 5, 5, 5 är jämnt.
    assert.equal(C.getStatus(mk([0, 2, 7, 12, 17, 22]), at(23)).mode, 'countdown');
  });

  test('isRegular på tom lista är falskt', () => {
    assert.equal(C.isRegular([]), false);
  });
});

describe('förutsägelse och förvarning', () => {
  // Jämna värkar var 5:e min, 60 s långa. Nästa väntas kl. 15, varning 14:30.
  const list = freeze(mk([0, 5, 10]));
  const LEAD = 30 * SEC;

  test('nedräkning med väntad tid och varningstid', () => {
    const st = C.getStatus(list, at(11), LEAD);
    assert.equal(st.mode, 'countdown');
    assert.equal(st.typical, 5 * MIN);
    assert.equal(st.expected, at(15));
    assert.equal(st.warnAt, at(14.5));
    assert.equal(st.lateAt, at(16.5));
    assert.equal(st.msToWarn, 3.5 * MIN);
    assert.equal(st.msToExpected, 4 * MIN);
    assert.equal(st.basedOnId, 'v3');
  });

  test('standardförvarningen är 30 s', () => {
    assert.equal(C.getStatus(list, at(11)).warnAt, at(14.5));
  });

  test('varningen slår till exakt vid väntad start − förvarning', () => {
    const before = C.getStatus(list, at(14.5) - 1, LEAD);
    assert.equal(before.mode, 'countdown');
    assert.equal(before.msToWarn, 1);
    assert.equal(C.shouldFireWarning(before, null), false);

    const now = C.getStatus(list, at(14.5), LEAD);
    assert.equal(now.mode, 'warn');
    assert.equal(C.shouldFireWarning(now, null), true);
    assert.equal(C.shouldFireWarning(now, now.basedOnId), false, 'bara en gång');
  });

  test('förvarning 0 s och 60 s', () => {
    assert.equal(C.getStatus(list, at(11), 0).warnAt, at(15));
    assert.equal(C.getStatus(list, at(11), 60 * SEC).warnAt, at(14));
    assert.equal(C.getStatus(list, at(15) - 1, 0).mode, 'countdown');
    assert.equal(C.getStatus(list, at(15), 0).mode, 'warn');
  });

  test('förvarning utanför 0–60 s begränsas', () => {
    assert.equal(C.getStatus(list, at(11), 120 * SEC).warnAt, at(14));
    assert.equal(C.getStatus(list, at(11), -5 * SEC).warnAt, at(15));
    assert.equal(C.getStatus(list, at(11), NaN).warnAt, at(14.5));
  });

  test('"Ta masken nu" står kvar till väntad start + 30 %, sedan "dröjer"', () => {
    assert.equal(C.getStatus(list, at(15), LEAD).mode, 'warn');
    assert.equal(C.getStatus(list, at(16.5), LEAD).mode, 'warn');
    const late = C.getStatus(list, at(16.5) + 1, LEAD);
    assert.equal(late.mode, 'late');
    assert.equal(C.shouldFireWarning(late, null), false);
  });

  test('tick-loop: varningen spelas en gång, vid rätt tidpunkt', () => {
    const fired = simulateTicks(list, at(10) + 60 * SEC, at(25), LEAD);
    assert.deepEqual(fired, [at(14.5)]);
  });

  test('ny värk ger ny varning – en per värk', () => {
    // Fortsätter med en värk kl. 15 och kollar två cykler i rad.
    const more = mk([0, 5, 10, 15]);
    let lastKey = null;
    const fired = [];
    for (let t = at(10) + 60 * SEC; t <= at(25); t += 100) {
      // Det loggen visar vid tiden t: framtida värkar finns inte, och en
      // värk som inte hunnit sluta är pågående.
      const visible = more
        .filter((c) => c.start <= t)
        .map((c) => (c.end > t ? { ...c, end: null } : c));
      const st = C.getStatus(visible, t, LEAD);
      if (C.shouldFireWarning(st, lastKey)) {
        fired.push(t);
        lastKey = st.basedOnId;
      }
    }
    assert.deepEqual(fired, [at(14.5), at(19.5)]);
  });

  test('om varningstiden passerade under värken visas varningen direkt när den slutar', () => {
    // Täta värkar (2 min), sista är 100 s lång, förvarning 60 s:
    // väntad kl. 6:00, varning 5:00, men värken slutar först 5:40.
    const tight = mk([0, 2, 4], [60, 60, 100]);
    const endTime = at(4) + 100 * SEC;
    const ongoing = tight.map((c, i) => (i === 2 ? { ...c, end: null } : c));
    assert.equal(C.getStatus(ongoing, endTime - 1, 60 * SEC).mode, 'ongoing');
    const st = C.getStatus(tight, endTime, 60 * SEC);
    assert.equal(st.mode, 'warn');
    assert.equal(C.shouldFireWarning(st, null), true);
  });

  test('ångrat "Värken börjar" tänder inte varningen igen', () => {
    const fired = C.getStatus(list, at(14.6), LEAD);
    const key = fired.basedOnId;
    const started = C.startContraction(list, at(14.7), 'x');
    const undone = C.undoLast(started);
    assert.equal(C.shouldFireWarning(C.getStatus(undone, at(14.8), LEAD), key), false);
  });
});

describe('jämna i följd', () => {
  test('räknas bakåt så länge intervallen ligger inom ±20 %', () => {
    // Intervall 9, 5, 5, 5, 5 → fyra jämna = 20 min, från kl. 9.
    const run = C.regularRun(mk([0, 9, 14, 19, 24, 29]));
    assert.equal(run.intervals, 4);
    assert.equal(run.ms, 20 * MIN);
    assert.equal(run.since, at(9));
  });

  test('kan vara längre än fönstret på 4 intervall', () => {
    const run = C.regularRun(mk([0, 5, 10, 15, 20, 25, 30]));
    assert.equal(run.intervals, 6);
    assert.equal(run.ms, 30 * MIN);
  });

  test('ojämna värkar nu → 0', () => {
    assert.equal(C.regularRun(mk([0, 5, 7, 15])).ms, 0);
  });

  test('pågående värk räknas med', () => {
    assert.equal(C.regularRun(mk([0, 5, 10], [60, 60, null])).ms, 10 * MIN);
  });

  test('efter en paus utan ny värk är jämnheten okänd', () => {
    const s = C.summary(mk([0, 5, 10]), at(40));
    assert.equal(s.regularity, 'unknown');
    assert.equal(s.regularFor, 0);
  });
});

describe('sammanfattning för senaste 60 min', () => {
  // En värk var 5:e min i 90 min (kl. 0–90), 60 s långa.
  const starts = Array.from({ length: 19 }, (_, i) => i * 5);
  const list = mk(starts);
  const now = at(90.5);

  test('räknar bara värkar inom fönstret', () => {
    const s = C.summary(list, now);
    assert.equal(s.count, 12); // kl. 35, 40, … 90
    assert.equal(s.avgInterval, 5 * MIN);
    assert.equal(s.avgDuration, 60 * SEC);
    assert.equal(s.regularity, 'regular');
    assert.equal(s.typical, 5 * MIN);
  });

  test('"jämna i följd" begränsas inte till 60 min', () => {
    assert.equal(C.summary(list, now).regularFor, 90 * MIN);
  });

  test('snittlängd med olika längder', () => {
    assert.equal(C.summary(mk([0, 5, 10], [40, 60, 80]), at(11)).avgDuration, 60 * SEC);
  });

  test('ojämna värkar syns i sammanfattningen', () => {
    const s = C.summary(mk([0, 5, 7, 15]), at(16));
    assert.equal(s.regularity, 'irregular');
    assert.equal(s.regularFor, 0);
    assert.match(C.summaryText(mk([0, 5, 7, 15]), at(16)), /ojämna/);
  });

  test('textsammanfattning att läsa upp', () => {
    const text = C.summaryText(list, now);
    const lines = text.split('\n');
    assert.equal(lines[0], 'Värkar senaste 60 min: 12 st');
    assert.equal(lines[1], 'Snittintervall: 5 min (start till start)');
    assert.equal(lines[2], 'Snittlängd: 1 min');
    assert.equal(lines[3], 'Jämna i följd: 1 tim 30 min');
    assert.match(lines[4], /^Senaste värken började kl\. \d\d:\d\d$/);
  });
});

describe('ändra i loggen', () => {
  test('"Värken börjar" lägger till en pågående värk', () => {
    const list = C.startContraction([], at(0), 'a');
    assert.deepEqual(list, [{ id: 'a', start: at(0), end: null }]);
  });

  test('ny värk kan inte börja före förra slutet', () => {
    const list = C.startContraction(mk([0], [120]), at(1), 'b');
    assert.equal(list[1].start, at(2));
  });

  test('ångra senaste tryck: start tas bort, slut öppnas igen', () => {
    const ended = mk([0, 5]);
    assert.equal(C.describeUndo(ended), 'end');
    const reopened = C.undoLast(ended);
    assert.equal(reopened.length, 2);
    assert.equal(reopened[1].end, null);
    assert.equal(C.describeUndo(reopened), 'start');
    const removed = C.undoLast(reopened);
    assert.deepEqual(removed.map((c) => c.id), ['v1']);
    assert.equal(ended[1].end, ended[1].start + 60 * SEC, 'indata ändras inte');
  });

  test('redigera och ta bort enskild värk', () => {
    const list = freeze(mk([0, 5, 10]));
    const edited = C.updateContraction(list, 'v2', { start: at(6), end: at(7) });
    assert.equal(edited[1].start, at(6));
    assert.equal(edited[1].end, at(7));
    assert.equal(list[1].start, at(5));
    const kept = C.updateContraction(list, 'v2', { end: at(5.5) });
    assert.equal(kept[1].start, at(5), 'start orörd när bara end ändras');
    assert.deepEqual(
      C.removeContraction(list, 'v2').map((c) => c.id),
      ['v1', 'v3'],
    );
  });

  test('validering av redigerad värk', () => {
    const list = mk([0, 5, 10]);
    const now = at(20);
    const ok = { id: 'v2', start: at(5), end: at(6) };
    assert.deepEqual(C.validateContraction(ok, list, now), []);
    assert.match(
      C.validateContraction({ id: 'v2', start: at(6), end: at(5) }, list, now).join(),
      /efter starten/,
    );
    assert.match(
      C.validateContraction({ id: 'v2', start: at(25), end: at(26) }, list, now).join(),
      /framtiden/,
    );
    assert.match(
      C.validateContraction({ id: 'v2', start: at(0.5), end: at(6) }, list, now).join(),
      /överlappar/,
    );
    assert.match(
      C.validateContraction({ id: 'v2', start: at(5), end: null }, list, now).join(),
      /senaste/,
    );
    assert.deepEqual(C.validateContraction({ id: 'v3', start: at(10), end: null }, list, now), []);
    assert.match(C.validateContraction({ id: 'v2', start: NaN, end: null }, list, now).join(), /Ogiltig/);
  });

  test('städning av sparad data', () => {
    const raw = [
      { id: 'b', start: at(5), end: at(6) },
      { id: 'a', start: at(0), end: null }, // gammal "pågående" – trasig
      { id: 'b', start: at(9), end: at(10) }, // dubblett
      { id: 'c', start: at(10), end: at(9) }, // slut före start
      { id: '', start: at(11), end: null },
      { start: at(12) },
      null,
      'skräp',
      { id: 'd', start: at(15), end: null },
    ];
    assert.deepEqual(C.sanitizeContractions(raw), [
      { id: 'b', start: at(5), end: at(6) },
      { id: 'd', start: at(15), end: null },
    ]);
    assert.deepEqual(C.sanitizeContractions('inte en lista'), []);
    assert.deepEqual(C.sanitizeContractions(null), []);
  });
});

describe('förvarningsinställning', () => {
  test('begränsas till 0–60 s, standard 30', () => {
    assert.equal(C.clampLead(-5), 0);
    assert.equal(C.clampLead(90), 60);
    assert.equal(C.clampLead(12.6), 13);
    assert.equal(C.clampLead('45'), 45);
    assert.equal(C.clampLead('abc'), 30);
    assert.equal(C.clampLead(''), 30);
    assert.equal(C.clampLead(null), 30);
    assert.equal(C.clampLead(undefined), 30);
  });
});

describe('testläge', () => {
  test('simulerad tid går 10× fortare', () => {
    const anchor = { real: 1_000_000, sim: 1_000_000 };
    assert.equal(C.scaledNow(1_000_000, anchor), 1_000_000);
    assert.equal(C.scaledNow(1_001_000, anchor), 1_010_000);
    assert.equal(C.scaledNow(1_001_000, anchor, 2), 1_002_000);
  });

  test('låtsasvärkar är jämna, avslutade och ger nedräkning direkt', () => {
    const now = at(100);
    const demo = C.makeDemoContractions(now);
    assert.equal(demo.length, 5);
    assert.ok(demo.every((c) => c.end != null && c.end <= now));
    assert.ok(demo.every((c) => c.id.startsWith('demo-')));
    assert.deepEqual(C.sanitizeContractions(demo), demo, 'giltig och sorterad');
    const st = C.getStatus(demo, now);
    assert.equal(st.mode, 'countdown');
    assert.equal(st.regular, true);
  });

  test('låtsasvärkar är deterministiska per frö', () => {
    const now = at(100);
    assert.deepEqual(C.makeDemoContractions(now), C.makeDemoContractions(now));
    assert.notDeepEqual(C.makeDemoContractions(now, { seed: 1 }), C.makeDemoContractions(now, { seed: 2 }));
  });

  test('låtsasvärkar håller sig jämna för många frön', () => {
    const now = at(100);
    for (let seed = 1; seed <= 200; seed++) {
      const st = C.getStatus(C.makeDemoContractions(now, { seed }), now);
      assert.equal(st.regular, true, `frö ${seed}`);
    }
  });
});

describe('formatering', () => {
  test('m:ss', () => {
    assert.equal(C.formatMinSec(0), '0:00');
    assert.equal(C.formatMinSec(65 * SEC), '1:05');
    assert.equal(C.formatMinSec(65 * SEC + 999), '1:05');
    assert.equal(C.formatMinSec(3723 * SEC), '1:02:03');
    assert.equal(C.formatMinSec(-500), '0:00');
  });

  test('nedräkning avrundas uppåt', () => {
    assert.equal(C.formatMinSec(14_001, 'ceil'), '0:15');
    assert.equal(C.formatMinSec(1, 'ceil'), '0:01');
    assert.equal(C.formatMinSec(-1, 'ceil'), '0:00');
  });

  test('läsbar längd', () => {
    assert.equal(C.formatDuration(45 * SEC), '45 s');
    assert.equal(C.formatDuration(5 * MIN), '5 min');
    assert.equal(C.formatDuration(5 * MIN + 10 * SEC), '5 min 10 s');
    assert.equal(C.formatDuration(65 * MIN), '1 tim 5 min');
    assert.equal(C.formatDuration(120 * MIN), '2 tim');
    assert.equal(C.formatDuration(null), '–');
  });

  test('klockslag', () => {
    assert.equal(C.formatClock(new Date(2026, 11, 5, 3, 7).getTime()), '03:07');
    assert.equal(C.formatClock(new Date(2026, 11, 5, 23, 59).getTime()), '23:59');
    assert.equal(C.formatClock(new Date(2026, 11, 5, 3, 7, 9).getTime(), true), '03:07:09');
  });
});

describe('klockslag vid redigering', () => {
  const local = (d, h, m, s = 0) => new Date(2026, 11, d, h, m, s).getTime();

  test('tolkar tid från tidsfältet', () => {
    assert.deepEqual(C.parseClock('14:05'), { h: 14, m: 5, s: 0 });
    assert.deepEqual(C.parseClock('04:05:30'), { h: 4, m: 5, s: 30 });
    assert.deepEqual(C.parseClock('4:05:30.000'), { h: 4, m: 5, s: 30 });
    assert.equal(C.parseClock(''), null);
    assert.equal(C.parseClock('24:00'), null);
    assert.equal(C.parseClock('12:60'), null);
    assert.equal(C.parseClock(null), null);
  });

  test('samma dygn', () => {
    assert.equal(C.resolveClockTime(14, 31, 0, local(5, 14, 30, 10)), local(5, 14, 31));
  });

  test('över midnatt framåt', () => {
    assert.equal(C.resolveClockTime(0, 2, 0, local(5, 23, 58)), local(6, 0, 2));
  });

  test('över midnatt bakåt', () => {
    assert.equal(C.resolveClockTime(23, 59, 30, local(6, 0, 1)), local(5, 23, 59, 30));
  });
});
