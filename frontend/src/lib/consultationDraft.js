/** Versioned local draft for doctor consultation fields (offline / outage safety). */

const VERSION = 'v1';
// Drafts from before the saved flag: only trusted for a day (they may be long-saved copies)
const LEGACY_DRAFT_MS = 24 * 60 * 60 * 1000;

const draftKey = (patientId) => `mamacare_consult:${VERSION}:${patientId || 'demo'}`;
const legacyKey = (patientId) => `mamacare_review_${patientId || 'demo'}`;

export function readConsultationDraft(patientId) {
  try {
    const raw = localStorage.getItem(draftKey(patientId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.data) return parsed;
    }
    const legacy = localStorage.getItem(legacyKey(patientId));
    if (legacy) {
      const data = JSON.parse(legacy);
      return { v: VERSION, savedAt: 0, data };
    }
  } catch {
    /* quota / private mode */
  }
  return null;
}

/**
 * The draft only when it holds changes the server does not have yet. A draft already saved to
 * the server is not restored: another doctor may have updated the chart since, and an old copy
 * on this computer must not overwrite their work.
 */
export function unsavedConsultationDraft(patientId, now = Date.now()) {
  const draft = readConsultationDraft(patientId);
  if (!draft?.data) return null;
  if (draft.synced === false) return draft;
  if (draft.synced === undefined && draft.savedAt && now - draft.savedAt < LEGACY_DRAFT_MS) return draft;
  return null;
}

/** `synced: true` once the server has exactly this data. */
export function writeConsultationDraft(patientId, data, { synced = false } = {}) {
  try {
    localStorage.setItem(
      draftKey(patientId),
      JSON.stringify({ v: VERSION, savedAt: Date.now(), synced, data })
    );
  } catch {
    /* quota / private mode */
  }
}
