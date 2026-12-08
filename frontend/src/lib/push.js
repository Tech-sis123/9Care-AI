/**
 * Notifications on this phone or computer (web push) for chat messages.
 *
 *   pushState()                 'unsupported' | 'ios-install' | 'denied' | 'on' | 'off'
 *   enablePush(api)             asks the browser, then tells the server; returns the new state
 *   syncPushSubscription(api)   on app start: re-links an existing subscription to whoever is signed in
 *   disablePushOnSignOut(api)   before signing out, so a shared phone stops getting her messages
 *   disablePush(api, who)       her "Turn off" choice: this device stops, and the app stops asking
 *
 * `api` is patientApi or doctorApi (the server works out who it is from the sign-in).
 */
import { getPushPublicKey } from './api';

export const pushSupported = () =>
  typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const isIos = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;

/** Registers the service worker once, when the app loads. */
export function registerServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Where this device stands. iPhones only allow it once 9Care is added to the Home Screen. */
export async function pushState() {
  if (!pushSupported()) return isIos() && !isInstalled() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'granted' && (await currentSubscription())) return 'on';
  return 'off';
}

const keyBytes = (base64) => {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

// She chose "Turn off" in her profile: the app stops asking until she turns it back on
const optOutKey = (who) => `mc_push_off_${who}`;
export const pushTurnedOff = (who) => {
  try {
    return localStorage.getItem(optOutKey(who)) === '1';
  } catch {
    return false;
  }
};
const rememberTurnedOff = (who, off) => {
  try {
    if (off) localStorage.setItem(optOutKey(who), '1');
    else localStorage.removeItem(optOutKey(who));
  } catch {
    /* fine */
  }
};

/** Asks for permission (must run from a tap) and links this device to the signed-in person. */
export async function enablePush(api, who) {
  if (who) rememberTurnedOff(who, false);
  if (!pushSupported()) return pushState();
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  registerServiceWorker();
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const { data } = await getPushPublicKey();
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(data.publicKey) });
  }
  await api.post('/push/subscription', sub.toJSON());
  return 'on';
}

/** Keeps the server's record current (after a new sign-in on this device). Silent on failure. */
export async function syncPushSubscription(api) {
  try {
    if (!pushSupported() || Notification.permission !== 'granted') return;
    const sub = await currentSubscription();
    if (sub) await api.post('/push/subscription', sub.toJSON());
  } catch {
    /* offline or not signed in: next time */
  }
}

/** This device stops getting this person's notifications (call before clearing the sign-in). */
export async function disablePushOnSignOut(api) {
  try {
    const sub = await currentSubscription();
    if (sub) await Promise.race([api.delete('/push/subscription', { data: { endpoint: sub.endpoint } }), new Promise((r) => setTimeout(r, 2500))]);
  } catch {
    /* signing out anyway */
  }
}

/** Her "Turn off": unsubscribes this device and tells the server to forget it. */
export async function disablePush(api, who) {
  rememberTurnedOff(who, true);
  const sub = await currentSubscription();
  if (sub) {
    await api.delete('/push/subscription', { data: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  return 'off';
}

// "Not now" on the prompt: ask again after a week
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
export const pushPromptSnoozed = (who) => {
  try {
    return Date.now() - Number(localStorage.getItem(`mc_push_snooze_${who}`) || 0) < SNOOZE_MS;
  } catch {
    return false;
  }
};
export const snoozePushPrompt = (who) => {
  try {
    localStorage.setItem(`mc_push_snooze_${who}`, String(Date.now()));
  } catch {
    /* fine */
  }
};
