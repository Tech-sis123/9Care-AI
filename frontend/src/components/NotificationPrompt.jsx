import { useEffect, useState } from 'react';
import { disablePush, enablePush, pushPromptSnoozed, pushState, pushTurnedOff, snoozePushPrompt } from '../lib/push';

/** Why "Turn on" failed: the server (answered with an error) or the connection (no answer) */
const turnOnError = (err) =>
  err?.response
    ? 'Notifications are not available yet. Please try again later. Messages still come by SMS.'
    : 'Could not turn on notifications. Check your connection and try again.';

const IOS_STEPS ='On iPhone, add 9Care to your Home Screen first: tap the Share button, then "Add to Home Screen", and open 9Care from there.';
// Shown only where she is waiting for a reply, so she knows why she gets no notifications
const BLOCKED_STEPS =
  'Notifications are blocked for 9Care on this phone. To allow them, tap the icon next to the web address, then Permissions (or Site settings), then Notifications, and choose Allow.';
const UNSUPPORTED_STEPS = 'This browser cannot show notifications. Open 9careai.com in Chrome to get them. Replies still come by SMS.';

/**
 * "Get a notification when …" card, shown where it makes sense (her chats, the doctors' chat list).
 * Hidden when notifications are already on, not possible on this device, blocked, or snoozed.
 * who: 'patient' | 'doctor'; api: patientApi | doctorApi
 * keyMoment: she is waiting for something (e.g. a doctor's reply), so the week-long "Not now" does not
 *   hide it here; "Not now" only hides it until she leaves. Never shown if she turned notifications off.
 */
export default function NotificationPrompt({ who, api, title, text, className = '', keyMoment = false }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    pushState().then((s) => {
      if (!live) return;
      // Blocked or not possible here: say how to fix it, but only where she waits for a reply, once a week
      const helpOnly = s === 'denied' || s === 'unsupported';
      if (s !== 'on' && pushTurnedOff(who)) setState('snoozed');
      else if (helpOnly && !keyMoment) setState('snoozed');
      else setState((!keyMoment || helpOnly) && pushPromptSnoozed(who) && s !== 'on' ? 'snoozed' : s);
    });
    return () => {
      live = false;
    };
  }, [who, keyMoment]);

  if (!state || ['on', 'snoozed'].includes(state)) return null;
  const helpText = { 'ios-install': IOS_STEPS, denied: BLOCKED_STEPS, unsupported: UNSUPPORTED_STEPS }[state];

  const turnOn = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await enablePush(api, who);
      setState(next);
      if (next === 'off') setError('Notifications were not turned on. You can try again any time.');
    } catch (err) {
      setError(turnOnError(err));
    } finally {
      setBusy(false);
    }
  };
  const later = () => {
    if (!keyMoment || state === 'denied' || state === 'unsupported') snoozePushPrompt(who);
    setState('snoozed');
  };

  return (
    <div className={`rounded-2xl border border-primary/25 bg-white p-4 shadow-sm space-y-2 ${className}`} role="region" aria-label="Notifications">
      <div className="flex items-start gap-3">
        <span className="material-symbols-outlined text-primary mt-0.5 w-6 overflow-hidden shrink-0" aria-hidden>notifications_active</span>
        <div className="flex-1 min-w-0 space-y-1">
          <p className="font-semibold text-sm text-on-surface">{title}</p>
          <p className="text-sm text-on-surface-variant">{helpText || text}</p>
        </div>
      </div>
      {error && <p className="text-xs text-error">{error}</p>}
      <div className="flex gap-2 justify-end">
        <button type="button" onClick={later} className="px-3 py-2 rounded-lg text-sm text-on-surface-variant hover:bg-surface-container">
          {helpText ? 'OK' : 'Not now'}
        </button>
        {state === 'off' && (
          <button type="button" onClick={turnOn} disabled={busy} className="px-4 py-2 rounded-lg bg-primary text-white text-sm font-semibold disabled:opacity-60">
            {busy ? 'Turning on…' : 'Turn on notifications'}
          </button>
        )}
      </div>
    </div>
  );
}

/** A settings row (profile pages): shows whether notifications are on and lets her turn them on or off. */
export function NotificationSetting({ api, who = 'patient', label = 'Message notifications' }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    pushState().then(setState);
  }, []);
  if (!state) return null;

  const status = {
    on: 'On for this phone or computer',
    off: 'Off. Get a notification when a message arrives.',
    denied: 'Blocked in your browser settings. Allow notifications for 9Care there to turn them on.',
    unsupported: 'This browser cannot show notifications. Messages still come by SMS.',
    'ios-install': IOS_STEPS,
  }[state];

  const turnOn = async () => {
    setBusy(true);
    setError('');
    try {
      setState(await enablePush(api, who));
    } catch (err) {
      setError(turnOnError(err));
    } finally {
      setBusy(false);
    }
  };
  const turnOff = async () => {
    setBusy(true);
    setError('');
    try {
      setState(await disablePush(api, who));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-3 py-3">
      <span className="material-symbols-outlined text-primary w-6 overflow-hidden shrink-0" aria-hidden>{state === 'on' ? 'notifications_active' : 'notifications'}</span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-on-surface">{label}</p>
        <p className="text-xs text-on-surface-variant">{status}</p>
        {error && <p className="text-xs text-error mt-1">{error}</p>}
      </div>
      {state === 'off' && (
        <button type="button" onClick={turnOn} disabled={busy} className="px-3 py-1.5 rounded-lg bg-primary text-white text-xs font-semibold disabled:opacity-60 shrink-0">
          {busy ? '…' : 'Turn on'}
        </button>
      )}
      {state === 'on' && (
        <button type="button" onClick={turnOff} disabled={busy} className="px-3 py-1.5 rounded-lg border border-primary/30 text-primary text-xs font-semibold disabled:opacity-60 shrink-0">
          {busy ? '…' : 'Turn off'}
        </button>
      )}
    </div>
  );
}
