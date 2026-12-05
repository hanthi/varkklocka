// Tester för alerts.js med påhittade webbläsar-API:er: ljud som måste låsas
// upp med ett tryck, vibration och wake lock – och att allt fungerar utan dem.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createAlerts, VIBRATION_PATTERN } from '../alerts.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function newLog() {
  return { created: 0, resumes: 0, silent: 0, oscillators: 0, stops: 0, resumeWorks: true, ctx: null, wakeRequests: 0, sentinels: [] };
}

/** AudioContext som startar avstängd och bara kan startas med resume(). */
function fakeAudioContext(log) {
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  return class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.currentTime = 0;
      this.destination = {};
      this.onstatechange = null;
      log.created++;
      log.ctx = this;
    }
    resume() {
      log.resumes++;
      return Promise.resolve().then(() => {
        if (log.resumeWorks) {
          this.state = 'running';
          if (this.onstatechange) this.onstatechange();
        }
      });
    }
    createBuffer() {
      return {};
    }
    createBufferSource() {
      return { connect() {}, start() { log.silent++; } };
    }
    createOscillator() {
      log.oscillators++;
      return { type: '', frequency: param(), connect() {}, start() {}, stop() { log.stops++; } };
    }
    createGain() {
      return { gain: param(), connect() {} };
    }
  };
}

function fakeDocument() {
  const listeners = {};
  return {
    visibilityState: 'visible',
    addEventListener(type, fn) {
      (listeners[type] ??= []).push(fn);
    },
    fire(type) {
      for (const fn of listeners[type] ?? []) fn({ type });
    },
  };
}

function fakeWakeLock(log, { fail = false } = {}) {
  return {
    async request(type) {
      log.wakeRequests++;
      if (fail) throw new Error('NotAllowedError');
      const onRelease = [];
      const sentinel = {
        type,
        addEventListener(t, fn) {
          if (t === 'release') onRelease.push(fn);
        },
        async release() {
          onRelease.forEach((fn) => fn());
        },
      };
      log.sentinels.push(sentinel);
      return sentinel;
    },
  };
}

function setup({ audio = true, vibrate, wakeLock, secure = true, wakeFail = false } = {}) {
  const log = newLog();
  const doc = fakeDocument();
  let now = 1_000_000;
  const win = { isSecureContext: secure, addEventListener() {} };
  if (audio) win.AudioContext = fakeAudioContext(log);
  const nav = {};
  if (vibrate) nav.vibrate = vibrate;
  if (wakeLock) nav.wakeLock = fakeWakeLock(log, { fail: wakeFail });
  const alerts = createAlerts({ win, doc, nav, clock: () => now });
  return { alerts, log, doc, advance: (ms) => (now += ms) };
}

// ---------------------------------------------------------------------------

describe('utan stöd i webbläsaren', () => {
  test('appen fungerar utan ljud, vibration och wake lock', async () => {
    const { alerts, doc } = setup({ audio: false });
    const seen = [];
    alerts.init((s) => seen.push(s));
    doc.fire('click');
    doc.fire('visibilitychange');
    await tick();
    assert.deepEqual(alerts.status(), { audio: 'unsupported', vibrate: false, wakeLock: 'unsupported' });
    assert.equal(alerts.playWarning(), false);
    assert.equal(alerts.playConfirm(), false);
    assert.equal(alerts.vibrateWarning(), false);
    assert.ok(seen.length > 0, 'gränssnittet får veta statusen');
  });

  test('vibration som kastar fel kraschar inte', () => {
    const { alerts } = setup({ vibrate: () => { throw new Error('nej'); } });
    assert.equal(alerts.vibrateWarning(), false);
  });
});

describe('ljud', () => {
  test('låses upp först vid första tryckningen', async () => {
    const { alerts, log, doc } = setup();
    alerts.init();
    assert.equal(log.created, 0, 'ingen AudioContext före första trycket');
    assert.equal(alerts.status().audio, 'locked');
    assert.equal(alerts.playWarning(), false);
    assert.equal(log.oscillators, 0);

    doc.fire('touchend');
    assert.equal(log.created, 1);
    assert.equal(log.silent, 1, 'tyst buffer spelas i samma tryck (iPhone)');
    await tick();
    assert.equal(alerts.status().audio, 'ready');

    doc.fire('click');
    assert.equal(log.created, 1, 'fler tryck skapar ingen ny AudioContext');
  });

  test('varningen är tre korta toner som inte loopar', async () => {
    const { alerts, log, doc } = setup();
    alerts.init();
    doc.fire('click');
    await tick();
    assert.equal(alerts.playWarning(), true);
    assert.equal(log.oscillators, 6, 'tre toner, var och en med överton');
    assert.equal(log.stops, log.oscillators, 'varje ton har ett slut');
  });

  test('ett tryck precis innan räcker även om ljudet inte hunnit starta', () => {
    const { alerts, log, doc } = setup();
    alerts.init();
    doc.fire('click'); // t.ex. knappen "Testa varningen"
    assert.equal(log.ctx.state, 'suspended');
    assert.equal(alerts.playWarning(), true);
  });

  test('spelar inget i efterhand om ljudet stängts av i bakgrunden', async () => {
    const { alerts, log, doc, advance } = setup();
    alerts.init();
    doc.fire('click');
    await tick();
    advance(60_000);
    log.ctx.state = 'suspended';
    log.resumeWorks = false;
    const before = { osc: log.oscillators, resumes: log.resumes };
    assert.equal(alerts.playWarning(), false);
    assert.equal(log.oscillators, before.osc, 'inga toner schemaläggs');
    assert.ok(log.resumes > before.resumes, 'försöker starta ljudet igen');
    assert.equal(alerts.status().audio, 'locked');
  });

  test('startar ljudet igen när appen får fokus', async () => {
    const { alerts, log, doc } = setup();
    alerts.init();
    doc.fire('click');
    await tick();
    log.ctx.state = 'suspended';
    doc.fire('visibilitychange');
    await tick();
    assert.equal(alerts.status().audio, 'ready');
  });
});

describe('vibration', () => {
  test('vibrerar med mönstret där det stöds', () => {
    const calls = [];
    const { alerts } = setup({ vibrate: (p) => (calls.push(p), true) });
    assert.equal(alerts.status().vibrate, true);
    assert.equal(alerts.vibrateWarning(), true);
    assert.deepEqual(calls, [VIBRATION_PATTERN]);
  });
});

describe('wake lock', () => {
  test('begärs direkt när appen öppnas', async () => {
    const { alerts, log } = setup({ wakeLock: true });
    alerts.init();
    await tick();
    assert.equal(log.wakeRequests, 1);
    assert.equal(log.sentinels[0].type, 'screen');
    assert.equal(alerts.status().wakeLock, 'active');
  });

  test('återaktiveras när appen får fokus igen', async () => {
    const { alerts, log, doc } = setup({ wakeLock: true });
    alerts.init();
    await tick();

    // Appen hamnar i bakgrunden: webbläsaren släpper låset.
    doc.visibilityState = 'hidden';
    await log.sentinels[0].release();
    doc.fire('visibilitychange');
    await tick();
    assert.equal(alerts.status().wakeLock, 'inactive');
    assert.equal(log.wakeRequests, 1, 'ingen begäran medan appen är dold');

    doc.visibilityState = 'visible';
    doc.fire('visibilitychange');
    await tick();
    assert.equal(log.wakeRequests, 2);
    assert.equal(alerts.status().wakeLock, 'active');
  });

  test('bara en begäran åt gången', async () => {
    const { alerts, log, doc } = setup({ wakeLock: true });
    alerts.init();
    doc.fire('click');
    doc.fire('touchend');
    await tick();
    assert.equal(log.wakeRequests, 1);
  });

  test('nekad begäran ger status error och provas igen vid nästa tryck', async () => {
    const { alerts, log, doc } = setup({ wakeLock: true, wakeFail: true });
    alerts.init();
    await tick();
    assert.equal(alerts.status().wakeLock, 'error');
    doc.fire('click');
    await tick();
    assert.equal(log.wakeRequests, 2);
  });

  test('kräver https', async () => {
    const { alerts, log } = setup({ wakeLock: true, secure: false });
    alerts.init();
    await tick();
    assert.equal(alerts.status().wakeLock, 'insecure');
    assert.equal(log.wakeRequests, 0);
  });
});
