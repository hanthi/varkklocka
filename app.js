/**
 * app.js – gränssnittet för värkklockan.
 *
 * All beräkning görs av rena funktioner i calc.js. Här finns bara tillstånd,
 * rendering och knapptryck. render() körs fyra gånger i sekunden och ritar
 * upp det läge som getStatus() säger.
 */
import * as C from './calc.js';
import { loadState, saveState, onExternalChange } from './storage.js';
import { initPwa, promptInstall } from './pwa.js';
import { createAlerts } from './alerts.js';

const TICK_MS = 250;
/** Skydd mot dubbeltryck på den stora knappen. */
const PRESS_GUARD_MS = 800;
/** Så länge syns "Ångra" på huvudskärmen efter ett tryck (verklig tid). */
const UNDO_VISIBLE_MS = 2 * C.MINUTE;
/** Påminn om att trycka "Värken slutar" när en värk pågått så här länge. */
const LONG_CONTRACTION_MS = 3 * C.MINUTE;
/** Steg för −/+ i redigeringen. */
const NUDGE_MS = 10 * C.SECOND;

const $ = (sel) => document.querySelector(sel);

const ui = {
  body: document.body,
  themeColor: document.querySelector('meta[name="theme-color"]'),
  testBanner: $('#test-banner'),
  testExit: $('#test-exit'),
  saveError: $('#save-error'),
  openLog: $('#open-log'),
  openSettings: $('#open-settings'),
  viewMain: $('#view-main'),
  viewLog: $('#view-log'),
  viewSettings: $('#view-settings'),
  eyebrow: $('#st-eyebrow'),
  time: $('#st-time'),
  headline: $('#st-headline'),
  sub: $('#st-sub'),
  sub2: $('#st-sub2'),
  facts: $('#st-facts'),
  soundHint: $('#sound-hint'),
  wakeWarning: $('#wake-warning'),
  capAudio: $('#cap-audio'),
  capVibrate: $('#cap-vibrate'),
  capWake: $('#cap-wake'),
  wakeAdvice: $('#wake-advice'),
  testAlert: $('#test-alert'),
  mainBtn: $('#main-btn'),
  undoBtn: $('#undo-btn'),
  sumText: $('#sum-text'),
  copySummary: $('#copy-summary'),
  logUndo: $('#log-undo'),
  logClear: $('#log-clear'),
  logHint: $('#log-hint'),
  logList: $('#log-list'),
  logEmpty: $('#log-empty'),
  lead: $('#lead'),
  leadOut: $('#lead-out'),
  testToggle: $('#test-toggle'),
  testBlocked: $('#test-blocked'),
  updateBanner: $('#update-banner'),
  updateReload: $('#update-reload'),
  offlineStatus: $('#offline-status'),
  installDone: $('#install-done'),
  installBtn: $('#install-btn'),
  installHelp: $('#install-help'),
  modal: $('#modal'),
  modalPanel: $('#modal-panel'),
  toast: $('#toast'),
};

// ---------------------------------------------------------------------------
// Tillstånd
// ---------------------------------------------------------------------------

/** Ljud, vibration och wake lock (alerts.js). */
const alerts = createAlerts();

/** Riktig data: { contractions, leadSeconds, lastWarnKey, theme }. Sparas. */
let real = loadState();
/** Testläge: { anchor, contractions, lastWarnKey }. Bara i minnet. */
let test = null;

let view = 'main';
let lastPressAt = 0;
let undoUntil = 0;
let logSignature = null;
let themeKey = '';
let lastFocus = null;
let toastTimer = 0;

const now = () => (test ? C.scaledNow(Date.now(), test.anchor) : Date.now());
const active = () => test ?? real;
const leadMs = () => real.leadSeconds * C.SECOND;

function latest(list) {
  const s = C.sortByStart(list);
  return s.length ? s[s.length - 1] : null;
}

function newId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Sparar bara den riktiga datan och inställningarna – testdata aldrig. */
function persist() {
  ui.saveError.hidden = saveState(real);
}

function setContractions(next) {
  const d = active();
  if (next === d.contractions) return;
  d.contractions = next;
  persist();
  render();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Sätt text och dölj elementet om texten är tom. */
function put(node, text) {
  if (node.textContent !== text) node.textContent = text;
  node.hidden = !text;
}

function undoLabel(kind) {
  if (kind === 'start') return 'Ångra ”Värken börjar”';
  if (kind === 'end') return 'Ångra ”Värken slutar”';
  return null;
}

function render() {
  const t = now();
  const d = active();
  const st = C.getStatus(d.contractions, t, leadMs());

  renderMain(t, st, d.contractions);
  if (view === 'log') renderLog(t, d.contractions);
  ui.testBanner.hidden = !test;
  updateThemeColor(st.mode);

  if (C.shouldFireWarning(st, d.lastWarnKey)) {
    d.lastWarnKey = st.basedOnId;
    persist();
    onWarning(st);
  }
}

function renderMain(t, st, list) {
  const last = latest(list);
  const sinceLast = last ? t - last.start : 0;
  const f = { eyebrow: '', time: '', headline: '', sub: '', sub2: '' };

  switch (st.mode) {
    case 'idle':
      if (st.reason === 'empty') {
        f.headline = 'Tryck när värken börjar';
        f.sub = 'Nedräkningen startar när det finns 3 värkar i följd.';
      } else {
        f.eyebrow =
          st.reason === 'pause' ? 'Paus – över 20 min sedan förra värken' : 'Sedan förra värken började';
        f.time = C.formatMinSec(sinceLast);
        f.sub =
          st.reason === 'pause'
            ? 'Nedräkningen börjar om efter 3 nya värkar.'
            : `${st.needed} ${st.needed === 1 ? 'värk' : 'värkar'} till behövs för nedräkning.`;
        f.sub2 = 'Ta masken vid första känningen.';
      }
      break;

    case 'countdown':
      f.eyebrow = 'Ta masken om';
      f.time = C.formatMinSec(st.msToWarn, 'ceil');
      f.sub = `Nästa värk väntas ca kl. ${C.formatClock(st.expected)} (om ${C.formatMinSec(st.msToExpected, 'ceil')})`;
      f.sub2 = `Jämna i ${C.formatDuration(C.regularRun(list).ms)} · typiskt intervall ${C.formatDuration(st.typical)}`;
      break;

    case 'warn':
      f.headline = 'Ta masken nu';
      f.sub = st.msToExpected > 0 ? `Värken väntas om ${C.formatMinSec(st.msToExpected, 'ceil')}` : 'Värken väntas nu';
      f.sub2 = 'Börja andas i masken. Tryck ”Värken börjar” när den kommer.';
      break;

    case 'late':
      f.eyebrow = `Väntades kl. ${C.formatClock(st.expected)}`;
      f.headline = 'Värken dröjer – ta masken när den börjar';
      f.sub = `Sedan förra värken: ${C.formatMinSec(sinceLast)}`;
      break;

    case 'irregular':
      f.eyebrow = 'Ojämna värkar';
      f.headline = 'Ta masken vid första känningen';
      f.sub = `Sedan förra värken: ${C.formatMinSec(sinceLast)}`;
      f.sub2 = 'Ingen nedräkning när värkarna är ojämna.';
      break;

    case 'ongoing':
      f.eyebrow = 'Värk pågår';
      f.time = C.formatMinSec(st.elapsed);
      f.headline = 'Långa, djupa andetag i masken';
      f.sub = 'När värken avtar: andas in utan mask och ut i masken, ungefär 3 gånger.';
      f.sub2 = st.elapsed > LONG_CONTRACTION_MS ? 'Har värken slutat? Glöm inte att trycka.' : '';
      break;
  }

  ui.body.dataset.mode = st.mode;
  ui.body.dataset.reason = st.reason ?? '';
  put(ui.eyebrow, f.eyebrow);
  put(ui.time, f.time);
  put(ui.headline, f.headline);
  put(ui.sub, f.sub);
  put(ui.sub2, f.sub2);
  put(ui.facts, factsText(st, list));
  // Efter omladdning är ljudet avstängt tills någon trycker (krävs på iPhone).
  ui.soundHint.hidden = !(list.length > 0 && alerts.status().audio === 'locked');

  const ongoing = st.mode === 'ongoing';
  const label = ongoing ? 'Värken slutar' : 'Värken börjar';
  if (ui.mainBtn.textContent !== label) ui.mainBtn.textContent = label;
  ui.mainBtn.classList.toggle('is-end', ongoing);

  const undoKind = Date.now() < undoUntil ? C.describeUndo(list) : null;
  ui.undoBtn.classList.toggle('is-hidden', !undoKind);
  ui.undoBtn.disabled = !undoKind;
  if (undoKind) {
    const text = undoLabel(undoKind);
    if (ui.undoBtn.textContent !== text) ui.undoBtn.textContent = text;
  }
}

/** Liten rad om förra värken under statusen. */
function factsText(st, list) {
  const [cur] = C.logRows(list); // nyast först
  if (!cur) return '';
  const interval = cur.interval != null && !cur.pause ? C.formatMinSec(cur.interval, 'round') : null;
  if (st.mode === 'ongoing') {
    return `Började kl. ${C.formatClock(cur.start)}${interval ? ` · ${interval} efter förra` : ''}`;
  }
  const parts = [`Förra kl. ${C.formatClock(cur.start)}`];
  if (cur.duration != null) parts.push(`${C.formatMinSec(cur.duration, 'round')} lång`);
  if (interval) parts.push(`intervall ${interval}`);
  return parts.join(' · ');
}

function updateThemeColor(mode) {
  const key = `${real.theme}|${view}|${mode}`;
  if (key === themeKey || !ui.themeColor) return;
  themeKey = key;
  const css = getComputedStyle(ui.body);
  const name = view !== 'main' ? '--bg' : mode === 'warn' ? '--warn-a' : mode === 'ongoing' ? '--ongoing-bg' : '--bg';
  const color = css.getPropertyValue(name).trim();
  if (color) ui.themeColor.setAttribute('content', color);
}

// ---------------------------------------------------------------------------
// Logg
// ---------------------------------------------------------------------------

function dayLabel(ms, t) {
  const startOfDay = (x) => {
    const d = new Date(x);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const diff = Math.round((startOfDay(t) - startOfDay(ms)) / (24 * 60 * C.MINUTE));
  if (diff === 0) return 'Idag';
  if (diff === 1) return 'Igår';
  return new Date(ms).toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' });
}

function renderLog(t, list) {
  const text = (test ? 'TESTDATA – inte riktiga värkar\n' : '') + C.summaryText(list, t);
  if (ui.sumText.textContent !== text) ui.sumText.textContent = text;

  const undoKind = C.describeUndo(list);
  ui.logUndo.disabled = !undoKind;
  const undoText = undoLabel(undoKind) ?? 'Ångra senaste';
  if (ui.logUndo.textContent !== undoText) ui.logUndo.textContent = undoText;
  ui.logClear.disabled = list.length === 0;

  const signature = `${dayLabel(t, t)}|${new Date(t).toDateString()}|${JSON.stringify(list)}`;
  if (signature !== logSignature) {
    logSignature = signature;
    buildLogList(list, t);
  }
}

function cell(label, value, extraClass = '') {
  const span = document.createElement('span');
  if (extraClass) span.className = extraClass;
  const small = document.createElement('small');
  small.textContent = label;
  const v = document.createElement('span');
  v.className = 'v';
  v.textContent = value;
  span.append(small, v);
  return span;
}

function buildLogList(list, t) {
  const rows = C.logRows(list);
  ui.logEmpty.hidden = rows.length > 0;
  ui.logHint.hidden = rows.length === 0;
  const items = [];
  let lastDay = null;
  for (const r of rows) {
    const day = dayLabel(r.start, t);
    if (day !== lastDay) {
      const h = document.createElement('li');
      h.className = 'log-day';
      h.textContent = day;
      items.push(h);
      lastDay = day;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'log-row';
    b.dataset.id = r.id;
    if (r.end == null) b.classList.add('is-ongoing');
    const intervalText =
      r.interval == null ? '–' : r.pause ? `paus ${C.formatDuration(r.interval)}` : C.formatMinSec(r.interval, 'round');
    b.append(
      cell('Start', C.formatClock(r.start)),
      cell('Längd', r.duration == null ? 'pågår' : C.formatMinSec(r.duration, 'round')),
      cell('Intervall', intervalText, r.pause ? 'is-pause' : ''),
    );
    const li = document.createElement('li');
    li.append(b);
    items.push(li);
  }
  ui.logList.replaceChildren(...items);
}

// ---------------------------------------------------------------------------
// Vyer (med webbläsarens bakåtknapp på Android)
// ---------------------------------------------------------------------------

function showView(name) {
  view = name;
  ui.body.dataset.view = name;
  ui.viewMain.hidden = name !== 'main';
  ui.viewLog.hidden = name !== 'log';
  ui.viewSettings.hidden = name !== 'settings';
  if (name === 'log') logSignature = null;
  if (name === 'settings') renderSettings();
  window.scrollTo(0, 0);
  render();
}

function openView(name) {
  if (view === name) return;
  history.pushState({ view: name }, '');
  showView(name);
}

function closeView() {
  if (history.state && history.state.view) history.back();
  else showView('main');
}

// ---------------------------------------------------------------------------
// Handlingar
// ---------------------------------------------------------------------------

function onMainButton() {
  const r = Date.now();
  if (r - lastPressAt < PRESS_GUARD_MS) return;
  lastPressAt = r;
  const list = active().contractions;
  const last = latest(list);
  const next =
    last && last.end == null ? C.endContraction(list, now()) : C.startContraction(list, now(), newId());
  undoUntil = r + UNDO_VISIBLE_MS;
  setContractions(next);
}

function undo() {
  const list = active().contractions;
  if (!C.describeUndo(list)) return;
  undoUntil = 0;
  setContractions(C.undoLast(list));
  toast('Ångrat');
}

/** Anropas en gång per värk när "Ta masken nu" slår till. */
function onWarning() {
  alerts.playWarning();
  alerts.vibrateWarning();
  // Visa alltid huvudskärmen när det är dags.
  if (!ui.modal.hidden) closeModal();
  if (view !== 'main') closeView();
}

function startTest() {
  const r = Date.now();
  test = {
    anchor: { real: r, sim: r },
    contractions: C.makeDemoContractions(r, { seed: (r % 1_000_000) + 1 }),
    lastWarnKey: null,
  };
  undoUntil = 0;
  logSignature = null;
  ui.body.dataset.test = '';
  render();
}

function stopTest() {
  test = null;
  undoUntil = 0;
  logSignature = null;
  delete ui.body.dataset.test;
  if (view === 'settings') renderSettings();
  render();
  toast('Testläget är avslutat');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* prova reservvägen */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function copySummary() {
  const prefix = test ? 'TESTDATA – inte riktiga värkar\n' : '';
  const ok = await copyText(prefix + C.summaryText(active().contractions, now()));
  toast(ok ? 'Sammanfattningen är kopierad' : 'Kunde inte kopiera – läs av texten i stället');
}

function toast(message) {
  ui.toast.textContent = message;
  ui.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    ui.toast.hidden = true;
  }, 2500);
}

// ---------------------------------------------------------------------------
// Dialoger (egna, inte confirm())
// ---------------------------------------------------------------------------

/**
 * actions: [{ label, kind, onClick(button) }]. onClick som returnerar true
 * håller dialogen öppen. Returnerar knapparna i samma ordning.
 */
function showModal({ title, text, content, actions = [] }) {
  lastFocus = document.activeElement;
  const h = document.createElement('h2');
  h.id = 'modal-title';
  h.tabIndex = -1;
  h.textContent = title;
  const children = [h];
  if (text) {
    const p = document.createElement('p');
    p.textContent = text;
    children.push(p);
  }
  if (content) children.push(content);
  const row = document.createElement('div');
  row.className = 'modal-actions';
  const buttons = actions.map((a) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${a.kind ?? ''}`.trim();
    b.textContent = a.label;
    b.addEventListener('click', () => {
      const keepOpen = a.onClick ? a.onClick(b) : false;
      if (!keepOpen) closeModal();
    });
    row.append(b);
    return b;
  });
  children.push(row);
  ui.modalPanel.replaceChildren(...children);
  ui.modal.hidden = false;
  h.focus();
  return buttons;
}

function closeModal() {
  if (ui.modal.hidden) return;
  ui.modal.hidden = true;
  ui.modalPanel.replaceChildren();
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  lastFocus = null;
}

function openClear() {
  showModal({
    title: test ? 'Rensa testloggen?' : 'Rensa hela loggen?',
    text: 'Alla värkar tas bort. Det går inte att ångra.',
    actions: [
      { label: 'Avbryt' },
      {
        label: 'Rensa allt',
        kind: 'danger',
        onClick: () => {
          active().lastWarnKey = null;
          undoUntil = 0;
          setContractions([]);
          toast('Loggen är rensad');
        },
      },
    ],
  });
}

function openEdit(id) {
  const orig = active().contractions.find((c) => c.id === id);
  if (!orig) return;
  const draft = { id, start: orig.start, end: orig.end };
  let saveBtn = null;

  const box = document.createElement('div');
  const info = document.createElement('p');
  info.className = 'edit-info';
  const errors = document.createElement('p');
  errors.className = 'edit-errors';
  errors.setAttribute('role', 'alert');

  function update() {
    const errs = C.validateContraction(draft, active().contractions, now());
    errors.textContent = errs.join(' ');
    if (saveBtn) saveBtn.disabled = errs.length > 0;
    info.textContent =
      draft.end != null
        ? `Längd ${C.formatMinSec(draft.end - draft.start, 'round')}`
        : 'Värken pågår. Tryck ”Värken slutar” på huvudskärmen när den är över.';
  }

  function timeField(label, key) {
    const row = document.createElement('div');
    row.className = 'edit-row';
    const input = document.createElement('input');
    input.type = 'time';
    input.step = '1';
    input.id = `edit-${key}`;
    const lab = document.createElement('label');
    lab.htmlFor = input.id;
    lab.textContent = label;
    const nudges = document.createElement('div');
    nudges.className = 'nudges';
    const write = () => {
      input.value = C.formatClock(draft[key], true);
    };
    const onInput = () => {
      const p = C.parseClock(input.value);
      if (!p) return;
      draft[key] = C.resolveClockTime(p.h, p.m, p.s, draft[key]);
      update();
    };
    input.addEventListener('input', onInput);
    input.addEventListener('change', onInput);
    for (const [text, delta] of [['−10 s', -NUDGE_MS], ['+10 s', NUDGE_MS]]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.textContent = text;
      b.setAttribute('aria-label', `${label} ${text}`);
      b.addEventListener('click', () => {
        draft[key] += delta;
        write();
        update();
      });
      nudges.append(b);
    }
    row.append(lab, input, nudges);
    write();
    return row;
  }

  box.append(timeField('Start', 'start'));
  if (orig.end != null) box.append(timeField('Slut', 'end'));
  box.append(info, errors);

  const buttons = showModal({
    title: 'Ändra värk',
    content: box,
    actions: [
      {
        label: 'Ta bort',
        kind: 'danger',
        onClick: (b) => {
          if (b.dataset.armed) {
            setContractions(C.removeContraction(active().contractions, id));
            toast('Värken är borttagen');
            return false;
          }
          b.dataset.armed = '1';
          b.textContent = 'Tryck igen för att ta bort';
          return true;
        },
      },
      { label: 'Avbryt' },
      {
        label: 'Spara',
        kind: 'primary',
        onClick: () => {
          const errs = C.validateContraction(draft, active().contractions, now());
          if (errs.length) {
            errors.textContent = errs.join(' ');
            return true;
          }
          setContractions(
            C.updateContraction(active().contractions, id, { start: draft.start, end: draft.end }),
          );
          toast('Ändringen är sparad');
          return false;
        },
      },
    ],
  });
  saveBtn = buttons[2];
  update();
}

// ---------------------------------------------------------------------------
// Inställningar
// ---------------------------------------------------------------------------

function applyTheme() {
  document.documentElement.dataset.theme = real.theme;
  themeKey = '';
}

function renderSettings() {
  ui.lead.value = String(real.leadSeconds);
  ui.leadOut.textContent = `${real.leadSeconds} s`;
  for (const r of document.querySelectorAll('input[name="theme"]')) r.checked = r.value === real.theme;
  ui.testToggle.textContent = test ? 'Avsluta testläge' : 'Starta testläge';
  ui.testBlocked.hidden = true;
}

// ---------------------------------------------------------------------------
// Installation och offline
// ---------------------------------------------------------------------------

const OFFLINE_TEXT = {
  preparing: 'Förbereder offline …',
  ready: '✓ Klar för offline – appen fungerar utan nät.',
  insecure: 'Offline kräver https. Det fungerar när appen är publicerad, t.ex. på GitHub Pages.',
  unsupported: 'Den här webbläsaren stöder inte offline.',
  error: 'Kunde inte förbereda offline. Ladda om sidan när du har nät.',
};

function renderPwa(s) {
  ui.offlineStatus.textContent = OFFLINE_TEXT[s.offline] ?? '';
  ui.offlineStatus.classList.toggle('is-ok', s.offline === 'ready');
  ui.installDone.hidden = !s.installed;
  ui.installBtn.hidden = s.installed || !s.canPrompt;
  ui.installHelp.hidden = s.installed;
  for (const p of ui.installHelp.querySelectorAll('[data-platform]')) {
    p.hidden = s.platform !== 'other' && p.dataset.platform !== s.platform;
  }
  ui.updateBanner.hidden = !s.updateReady;
}

// ---------------------------------------------------------------------------
// Ljud, vibration och wake lock
// ---------------------------------------------------------------------------

const AUDIO_TEXT = { ready: 'På', locked: 'Tryck var som helst för att slå på', unsupported: 'Stöds inte här' };
const WAKE_TEXT = {
  pending: 'Väntar …',
  active: 'Ja',
  inactive: 'Inte just nu',
  error: 'Gick inte',
  unsupported: 'Stöds inte här',
  insecure: 'Kräver https',
};
const WAKE_FAILED = ['error', 'unsupported', 'insecure'];

function setStatus(node, text, ok) {
  if (node.textContent !== text) node.textContent = text;
  node.classList.toggle('is-ok', ok === true);
  node.classList.toggle('is-bad', ok === false);
}

function renderAlerts(s) {
  setStatus(ui.capAudio, AUDIO_TEXT[s.audio], s.audio === 'ready' ? true : s.audio === 'unsupported' ? false : null);
  setStatus(ui.capVibrate, s.vibrate ? 'Stöds' : 'Stöds inte här', s.vibrate ? true : null);
  setStatus(ui.capWake, WAKE_TEXT[s.wakeLock] ?? '–', s.wakeLock === 'active' ? true : WAKE_FAILED.includes(s.wakeLock) ? false : null);
  const failed = WAKE_FAILED.includes(s.wakeLock);
  ui.wakeAdvice.hidden = !failed;
  ui.wakeWarning.hidden = !failed;
  // soundHint uppdateras i renderMain, inte här: annars döljs knappen redan
  // när fingret lyfts och klicket når den aldrig.
}

function testAlert() {
  // Själva trycket har redan låst upp ljudet (se alerts.init).
  const sound = alerts.playWarning();
  const vibration = alerts.vibrateWarning();
  if (sound && vibration) toast('Ljud och vibration');
  else if (sound) toast('Ljud spelat (ingen vibration här)');
  else if (vibration) toast('Vibration (inget ljud här)');
  else toast('Varken ljud eller vibration stöds här');
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

function bindEvents() {
  ui.mainBtn.addEventListener('click', onMainButton);
  ui.undoBtn.addEventListener('click', undo);
  ui.logUndo.addEventListener('click', undo);
  ui.logClear.addEventListener('click', openClear);
  ui.copySummary.addEventListener('click', copySummary);
  ui.openLog.addEventListener('click', () => openView('log'));
  ui.openSettings.addEventListener('click', () => openView('settings'));
  for (const b of document.querySelectorAll('[data-back]')) b.addEventListener('click', closeView);
  ui.testExit.addEventListener('click', stopTest);
  ui.updateReload.addEventListener('click', () => location.reload());
  ui.testAlert.addEventListener('click', testAlert);
  ui.soundHint.addEventListener('click', () => {
    if (alerts.playConfirm()) toast('Ljudet är på');
  });
  ui.installBtn.addEventListener('click', () => {
    promptInstall();
  });

  ui.logList.addEventListener('click', (e) => {
    const row = e.target.closest('.log-row');
    if (row) openEdit(row.dataset.id);
  });

  ui.lead.addEventListener('input', () => {
    real.leadSeconds = C.clampLead(ui.lead.value);
    ui.leadOut.textContent = `${real.leadSeconds} s`;
    persist();
    render();
  });

  for (const r of document.querySelectorAll('input[name="theme"]')) {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      real.theme = r.value === 'light' ? 'light' : 'dark';
      applyTheme();
      persist();
      render();
    });
  }

  ui.testToggle.addEventListener('click', () => {
    if (test) {
      stopTest();
      return;
    }
    const last = latest(real.contractions);
    if (last && last.end == null) {
      ui.testBlocked.hidden = false;
      return;
    }
    startTest();
    closeView();
  });

  ui.modal.addEventListener('click', (e) => {
    if (e.target === ui.modal) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });

  window.addEventListener('popstate', (e) => {
    closeModal();
    showView(e.state && e.state.view ? e.state.view : 'main');
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) render();
  });

  onExternalChange((state) => {
    real = state;
    applyTheme();
    logSignature = null;
    if (view === 'settings') renderSettings();
    render();
  });
}

applyTheme();
persist(); // visar en varning direkt om det inte går att spara
bindEvents();
alerts.init(renderAlerts); // låser upp ljudet vid första trycket, håller skärmen tänd
// Efter omladdning: börja alltid på huvudskärmen.
if (history.state && history.state.view) history.replaceState(null, '');
showView('main');
setInterval(render, TICK_MS);
initPwa(renderPwa);
