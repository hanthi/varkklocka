/**
 * pwa.js – service worker, uppdateringar och installation på hemskärmen.
 * Allt är valfritt: appen fungerar även där inget av detta stöds.
 *
 * initPwa(onChange) anropar onChange med:
 *   offline:     'preparing' | 'ready' | 'insecure' | 'unsupported' | 'error'
 *   updateReady: en ny version har installerats – ladda om när det passar
 *   canPrompt:   webbläsaren kan visa en egen installationsruta (Android/Chrome)
 *   installed:   appen körs från hemskärmen
 *   platform:    'ios' | 'android' | 'other'
 */

const state = {
  offline: 'preparing',
  updateReady: false,
  canPrompt: false,
  installed: false,
  platform: 'other',
};
let deferredPrompt = null;
let listener = () => {};

const emit = () => listener({ ...state });

export function isStandalone() {
  try {
    if (window.matchMedia('(display-mode: standalone)').matches) return true;
  } catch {
    /* äldre webbläsare */
  }
  return navigator.standalone === true;
}

function detectPlatform() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'other';
}

async function registerServiceWorker() {
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  sw.addEventListener('controllerchange', () => {
    // Första installationen tar också kontroll – det är ingen uppdatering.
    if (hadController) {
      state.updateReady = true;
      emit();
    }
  });
  try {
    const reg = await sw.register('./sw.js', { scope: './' });
    await sw.ready;
    state.offline = 'ready';
    emit();
    // Leta efter ny version när appen öppnas igen.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) reg.update().catch(() => {});
    });
  } catch {
    state.offline = 'error';
    emit();
  }
}

export function initPwa(onChange) {
  listener = onChange;
  state.installed = isStandalone();
  state.platform = detectPlatform();

  if (!window.isSecureContext) state.offline = 'insecure';
  else if (!('serviceWorker' in navigator)) state.offline = 'unsupported';
  else registerServiceWorker();

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    state.canPrompt = true;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    state.canPrompt = false;
    state.installed = true;
    emit();
  });
  emit();
}

/** Visa webbläsarens installationsruta (där det stöds). */
export async function promptInstall() {
  if (!deferredPrompt) return false;
  const prompt = deferredPrompt;
  deferredPrompt = null;
  state.canPrompt = false;
  try {
    prompt.prompt();
    const { outcome } = await prompt.userChoice;
    if (outcome === 'accepted') state.installed = true;
    return outcome === 'accepted';
  } catch {
    return false;
  } finally {
    emit();
  }
}
