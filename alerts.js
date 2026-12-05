/**
 * alerts.js – ljud, vibration och wake lock för förvarningen.
 *
 * Allt upptäcks med feature detection och är valfritt: appen fungerar även
 * där inget av det stöds. createAlerts() tar miljön som argument, så att
 * modulen kan testas i Node med påhittade webbläsar-API:er.
 *
 * status():
 *   audio:    'ready' | 'locked' (väntar på ett tryck) | 'unsupported'
 *   vibrate:  true | false
 *   wakeLock: 'pending' | 'active' | 'inactive' | 'error' | 'unsupported' | 'insecure'
 */

/** Vibrationsmönster i ms: vibrera, paus, vibrera … */
export const VIBRATION_PATTERN = [250, 120, 250, 120, 250];
/** Kort stigande treklang (G5, H5, E6), totalt knappt en sekund. */
const WARNING_NOTES = [784, 988, 1319];
const NOTE_GAP_S = 0.2;
const NOTE_LENGTH_S = 0.55;
const WARNING_GAIN = 0.35;
const CONFIRM_GAIN = 0.15;
/**
 * Direkt efter ett tryck är resume() på väg men ljudet har inte hunnit starta.
 * Då får vi ändå schemalägga toner – de spelas några millisekunder senare.
 */
const GESTURE_GRACE_MS = 1000;
const GESTURE_EVENTS = ['pointerup', 'touchend', 'click', 'keydown'];

export function createAlerts({
  win = globalThis,
  doc = globalThis.document,
  nav = globalThis.navigator,
  clock = () => Date.now(),
} = {}) {
  const AudioCtx = win.AudioContext || win.webkitAudioContext;
  let ctx = null;
  let unlockedAt = -Infinity;
  let wakeLock = null;
  let wakeRequest = null;
  let wakeState = 'pending';
  let listener = () => {};

  function status() {
    return {
      audio: !AudioCtx ? 'unsupported' : ctx && ctx.state === 'running' ? 'ready' : 'locked',
      vibrate: !!nav && typeof nav.vibrate === 'function',
      wakeLock: wakeState,
    };
  }

  const emit = () => listener(status());

  function tryResume() {
    try {
      const p = ctx.resume && ctx.resume();
      if (p && typeof p.then === 'function') p.then(emit, emit);
    } catch {
      /* ignoreras */
    }
  }

  // ---------------------------------------------------------------------------
  // Ljud
  // ---------------------------------------------------------------------------

  /** Lås upp ljudet. Måste anropas direkt i ett tryck (krävs på iPhone). */
  function unlockAudio() {
    if (!AudioCtx) return;
    if (ctx && ctx.state === 'running') return;
    try {
      if (!ctx) {
        ctx = new AudioCtx();
        ctx.onstatechange = emit;
      }
      unlockedAt = clock();
      // iOS: spela en tyst buffer i samma tryck för att låsa upp ljudet.
      const silent = ctx.createBufferSource();
      silent.buffer = ctx.createBuffer(1, 1, 22050);
      silent.connect(ctx.destination);
      silent.start(0);
      tryResume();
    } catch {
      /* utan ljud fungerar appen ändå */
    }
    emit();
  }

  function canPlay() {
    if (!ctx || ctx.state === 'closed') return false;
    if (ctx.state === 'running') return true;
    if (clock() - unlockedAt < GESTURE_GRACE_MS) return true;
    // Ljudet har stängts av (t.ex. i bakgrunden). Försök starta igen, men
    // schemalägg inget som annars kunde spelas upp långt senare.
    tryResume();
    return false;
  }

  function tone(freq, start, length, out, gain = 1) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(gain, start + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, start + length);
    osc.connect(env);
    env.connect(out);
    osc.start(start);
    osc.stop(start + length + 0.05);
  }

  /** Spelar tonerna en gång. Inget loopar. */
  function chime(notes, gain) {
    if (!canPlay()) return false;
    try {
      const master = ctx.createGain();
      master.gain.value = gain;
      master.connect(ctx.destination);
      const t0 = ctx.currentTime + 0.03;
      notes.forEach((freq, i) => {
        const start = t0 + i * NOTE_GAP_S;
        tone(freq, start, NOTE_LENGTH_S, master);
        tone(freq * 2, start, NOTE_LENGTH_S * 0.6, master, 0.25); // överton – låter som en klocka
      });
      return true;
    } catch {
      return false;
    }
  }

  const playWarning = () => chime(WARNING_NOTES, WARNING_GAIN);
  const playConfirm = () => chime([WARNING_NOTES[1]], CONFIRM_GAIN);

  // ---------------------------------------------------------------------------
  // Vibration
  // ---------------------------------------------------------------------------

  function vibrateWarning() {
    try {
      return !!nav && typeof nav.vibrate === 'function' && nav.vibrate(VIBRATION_PATTERN) !== false;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Wake lock – håller skärmen tänd medan appen är öppen
  // ---------------------------------------------------------------------------

  function requestWakeLock() {
    if (!win.isSecureContext) {
      wakeState = 'insecure';
      emit();
      return null;
    }
    if (!nav || !nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
      wakeState = 'unsupported';
      emit();
      return null;
    }
    if (wakeLock || wakeRequest || doc.visibilityState !== 'visible') return wakeRequest;

    wakeRequest = (async () => {
      try {
        const sentinel = await nav.wakeLock.request('screen');
        wakeLock = sentinel;
        wakeState = 'active';
        // Webbläsaren släpper låset när appen hamnar i bakgrunden.
        sentinel.addEventListener('release', () => {
          if (wakeLock === sentinel) wakeLock = null;
          wakeState = 'inactive';
          emit();
        });
      } catch {
        wakeState = 'error';
      } finally {
        wakeRequest = null;
        emit();
      }
    })();
    return wakeRequest;
  }

  // ---------------------------------------------------------------------------

  function init(onChange) {
    listener = onChange || (() => {});
    const onGesture = () => {
      unlockAudio();
      if (!wakeLock) requestWakeLock();
    };
    for (const type of GESTURE_EVENTS) {
      doc.addEventListener(type, onGesture, { capture: true, passive: true });
    }
    // Återaktivera när appen får fokus igen.
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'visible') {
        requestWakeLock();
        if (ctx && ctx.state !== 'running') tryResume();
      }
      emit();
    });
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('focus', () => requestWakeLock());
    }
    requestWakeLock();
    emit();
  }

  return { init, status, unlockAudio, playWarning, playConfirm, vibrateWarning, requestWakeLock };
}
