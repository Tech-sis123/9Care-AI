import { AI_CONSENT_TEXT } from '../lib/aiConsent';

/** "Your messages ... improve 9Care AI" with I agree / Not now. Shown once, before her first message. */
const ConsentNotice = ({ open, saving, error, onAgree, onCancel }) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[95] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="consent-title">
      <div className="bg-white w-full max-w-[440px] rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl space-y-5">
        <div className="w-14 h-14 rounded-full bg-tertiary-fixed flex items-center justify-center mx-auto">
          <span className="material-symbols-outlined text-primary text-3xl" aria-hidden>verified_user</span>
        </div>
        <div className="text-center space-y-2">
          <h2 id="consent-title" className="font-headline-md text-xl text-primary">Before you send</h2>
          <p className="text-base text-on-surface leading-relaxed">{AI_CONSENT_TEXT}</p>
          <p className="text-xs text-on-surface-variant">You can read this again any time on your profile page.</p>
        </div>
        {error && <p className="text-sm text-error text-center">{error}</p>}
        <div className="space-y-2">
          <button
            type="button"
            onClick={onAgree}
            disabled={saving}
            className="w-full py-3 rounded-xl bg-primary text-white font-semibold text-base hover:opacity-95 disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'I agree'}
          </button>
          <button type="button" onClick={onCancel} className="w-full py-2 text-sm font-semibold text-on-surface-variant hover:text-primary">
            Not now
          </button>
        </div>
      </div>
    </div>
  );
};

export default ConsentNotice;
