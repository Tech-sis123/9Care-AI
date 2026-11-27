import { useCallback, useRef, useState } from 'react';
import { getPatientMe, giveAiConsent } from './api';
import { getPatientId } from './auth';

/** Shown before her first message to a doctor or the AI (draft wording, for the company to review). */
export const AI_CONSENT_TEXT =
  'Your messages and health information are used to train and improve 9Care AI. By tapping I agree, you accept this.';

const cacheKey = () => `mc_ai_consent_${getPatientId() || ''}`;
const cached = () => {
  try {
    return localStorage.getItem(cacheKey()) === '1';
  } catch {
    return false;
  }
};
export const rememberConsent = () => {
  try {
    localStorage.setItem(cacheKey(), '1');
  } catch {
    /* the server still has it */
  }
};

/**
 * Runs an action once she has agreed; asks first if she hasn't.
 *   const consent = useAiConsent();
 *   consent.run(() => send());        // and render <ConsentNotice {...consent.notice} />
 */
export function useAiConsent() {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(null);

  const run = useCallback(async (action) => {
    if (cached()) return action();
    try {
      const { data } = await getPatientMe();
      if (data?.ai_consent_at) {
        rememberConsent();
        return action();
      }
    } catch {
      /* ask anyway */
    }
    pending.current = action;
    setError('');
    setOpen(true);
    return undefined;
  }, []);

  const agree = async () => {
    setSaving(true);
    setError('');
    try {
      await giveAiConsent();
      rememberConsent();
      setOpen(false);
      const action = pending.current;
      pending.current = null;
      await action?.();
    } catch {
      setError('Could not save. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    pending.current = null;
    setOpen(false);
  };

  return { run, notice: { open, saving, error, onAgree: agree, onCancel: cancel } };
}
