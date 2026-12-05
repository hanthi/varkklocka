/**
 * storage.js – sparar riktig data i localStorage. Allt inom try/catch:
 * privat surfning, full lagring eller avstängd lagring får aldrig krascha appen.
 *
 * Testläget sparas aldrig här – det lever bara i minnet.
 */
import { sanitizeContractions, clampLead, LEAD_DEFAULT_S } from './calc.js';

export const STORAGE_KEY = 'varkklocka.v1';

export function defaultState() {
  return { contractions: [], leadSeconds: LEAD_DEFAULT_S, lastWarnKey: null, theme: 'dark' };
}

function normalize(obj) {
  if (!obj || typeof obj !== 'object') return defaultState();
  return {
    contractions: sanitizeContractions(obj.contractions),
    leadSeconds: clampLead(obj.leadSeconds),
    lastWarnKey: typeof obj.lastWarnKey === 'string' ? obj.lastWarnKey : null,
    theme: obj.theme === 'light' ? 'light' : 'dark',
  };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalize(JSON.parse(raw)) : defaultState();
  } catch {
    return defaultState();
  }
}

/** @returns {boolean} true om det gick att spara */
export function saveState(state) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: 1,
        contractions: state.contractions,
        leadSeconds: state.leadSeconds,
        lastWarnKey: state.lastWarnKey,
        theme: state.theme,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/** Anropar callback med nytt tillstånd om en annan flik ändrar datan. */
export function onExternalChange(callback) {
  try {
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY || e.key === null) callback(loadState());
    });
  } catch {
    /* utan storage-händelser fungerar appen ändå */
  }
}
