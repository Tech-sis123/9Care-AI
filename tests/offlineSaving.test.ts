import { beforeEach, describe, expect, it, vi } from 'vitest';

// The browser's storage, for the frontend modules under test
class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, String(v));
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  clear() {
    this.data.clear();
  }
}
const storage = new MemoryStorage();
(globalThis as any).localStorage = storage;
(globalThis as any).sessionStorage = new MemoryStorage();

// @ts-expect-error plain JS frontend module
const api = await import('../frontend/src/lib/api.js');
// @ts-expect-error plain JS frontend module
const drafts = await import('../frontend/src/lib/consultationDraft.js');
// @ts-expect-error plain JS frontend module
const auth = await import('../frontend/src/lib/auth.js');

const PID = 'p1';
const KEY = `mc_intake_pending_${PID}`;
const offline = () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }); // no response
const refused = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: {} } });
const queue = () => JSON.parse(storage.getItem(KEY) || '{}');

let server: Record<string, Record<string, unknown>>;
let network: 'up' | 'down' | number;
beforeEach(() => {
  storage.clear();
  server = {};
  network = 'up';
  api.patientApi.patch = vi.fn(async (_url: string, body: any) => {
    if (network === 'down') throw offline();
    if (typeof network === 'number') throw refused(network);
    server[body.domain] = { ...(server[body.domain] || {}), ...Object.fromEntries(body.responses.map((r: any) => [r.question_key, r.value])) };
    return { data: { ok: true } };
  });
  api.patientApi.post = vi.fn(async (url: string, body: any) => {
    if (network === 'down') throw offline();
    if (typeof network === 'number') throw refused(network);
    const kind = url.endsWith('/profile') ? 'profile' : 'pregnancy';
    server[kind] = { ...(server[kind] || {}), ...body };
    return { data: { ok: true } };
  });
});

describe('profile and pregnancy answers from the questionnaire on a bad network', () => {
  const RKEY = `mc_record_pending_${PID}`;
  const record = () => JSON.parse(storage.getItem(RKEY) || '{}');

  it('keeps LMP, G/P and profile fields on the phone and sends them when back', async () => {
    network = 'down';
    await api.savePregnancyKeepingOffline(PID, { lmp_date: '2026-06-01T00:00:00.000Z', gravidity: 2, parity: undefined }).catch(() => {});
    await api.savePregnancyKeepingOffline(PID, { gravidity: 3, genotype: 'AS' }).catch(() => {});
    await api.saveProfileKeepingOffline(PID, { name: 'Ada', address: 'Benin City' }).catch(() => {});
    expect(record()).toEqual({
      pregnancy: { lmp_date: '2026-06-01T00:00:00.000Z', gravidity: 3, genotype: 'AS' },
      profile: { name: 'Ada', address: 'Benin City' },
    });
    network = 'up';
    expect(await api.flushPendingIntake(PID)).toBe(true);
    expect(server.pregnancy).toEqual({ lmp_date: '2026-06-01T00:00:00.000Z', gravidity: 3, genotype: 'AS' });
    expect(server.profile).toEqual({ name: 'Ada', address: 'Benin City' });
    expect(storage.getItem(RKEY)).toBeNull();
  });

  it('a newer value saved online is not overwritten by the old one on the phone', async () => {
    network = 'down';
    await api.savePregnancyKeepingOffline(PID, { lmp_date: 'old', genotype: 'AA' }).catch(() => {});
    network = 'up';
    await api.savePregnancyKeepingOffline(PID, { lmp_date: 'new' });
    expect(record()).toEqual({ pregnancy: { genotype: 'AA' } });
    await api.flushPendingIntake(PID);
    expect(server.pregnancy).toEqual({ lmp_date: 'new', genotype: 'AA' });
  });

  it('submit waits while the record still cannot be sent', async () => {
    network = 'down';
    await api.saveProfileKeepingOffline(PID, { name: 'Ada' }).catch(() => {});
    network = 503;
    expect(await api.flushPendingIntake(PID)).toBe(false);
    network = 400;
    expect(await api.flushPendingIntake(PID)).toBe(true); // refused: dropped, not stuck
  });
});

describe('health profile answers on a bad network', () => {
  it('keeps answers on the phone when the network fails, newest answer per question', async () => {
    network = 'down';
    await expect(api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'A' }])).rejects.toThrow();
    await expect(api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'B' }, { question_key: 'q2', value: 'X' }])).rejects.toThrow();
    expect(queue()).toEqual({ medical: [{ question_key: 'q1', value: 'B' }, { question_key: 'q2', value: 'X' }] });
  });

  it('sends them when the network is back and empties the phone copy', async () => {
    network = 'down';
    await api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'A' }]).catch(() => {});
    await api.saveIntake(PID, 'biodata', [{ question_key: 'b1', value: 'Ada' }]).catch(() => {});
    expect(await api.flushPendingIntake(PID)).toBe(false); // still offline: kept
    expect(Object.keys(queue())).toEqual(['medical', 'biodata']);
    network = 'up';
    expect(await api.flushPendingIntake(PID)).toBe(true);
    expect(server).toEqual({ medical: { q1: 'A' }, biodata: { b1: 'Ada' } });
    expect(storage.getItem(KEY)).toBeNull();
  });

  it('never puts an old offline answer back over a newer one saved online', async () => {
    network = 'down';
    await api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'old' }, { question_key: 'q2', value: 'keep' }]).catch(() => {});
    network = 'up';
    await api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'new' }]);
    expect(queue()).toEqual({ medical: [{ question_key: 'q2', value: 'keep' }] }); // q1 left the queue
    await api.flushPendingIntake(PID);
    expect(server.medical).toEqual({ q1: 'new', q2: 'keep' });
  });

  it('drops answers the server refuses, so submit is not blocked for ever', async () => {
    network = 'down';
    await api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'bad' }]).catch(() => {});
    network = 400;
    expect(await api.flushPendingIntake(PID)).toBe(true);
    expect(storage.getItem(KEY)).toBeNull();
  });

  it('keeps them when the server is down or busy (try again later)', async () => {
    for (const status of [500, 503, 429, 408]) {
      network = 'down';
      await api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'A' }]).catch(() => {});
      network = status;
      expect(await api.flushPendingIntake(PID)).toBe(false);
      expect(queue().medical).toHaveLength(1);
    }
  });

  it('does not queue answers the server refused straight away', async () => {
    network = 422;
    await expect(api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'A' }])).rejects.toThrow();
    expect(storage.getItem(KEY)).toBeNull();
  });

  it('copes with a damaged phone copy', async () => {
    storage.setItem(KEY, '{not json');
    expect(await api.flushPendingIntake(PID)).toBe(true);
    network = 'down';
    await api.saveIntake(PID, 'medical', [{ question_key: 'q1', value: 'A' }]).catch(() => {});
    expect(queue()).toEqual({ medical: [{ question_key: 'q1', value: 'A' }] });
  });

  it('keeps each patient separate on a shared phone', async () => {
    network = 'down';
    await api.saveIntake('p1', 'medical', [{ question_key: 'q1', value: 'A' }]).catch(() => {});
    network = 'up';
    expect(await api.flushPendingIntake('p2')).toBe(true);
    expect(api.patientApi.patch).toHaveBeenCalledTimes(1); // only the failed save; p2 had nothing
    expect(queue().medical).toHaveLength(1);
  });
});

describe("doctor's consultation draft", () => {
  const data = { booking: { booking_weight: '68' }, investigations: {}, consult: { important_remarks: 'BP check' } };

  it('restores work that never reached the server', () => {
    drafts.writeConsultationDraft('p1', data);
    expect(drafts.unsavedConsultationDraft('p1')?.data).toEqual(data);
  });

  it('does not restore a copy already saved, so it cannot overwrite newer notes from another doctor', () => {
    drafts.writeConsultationDraft('p1', data, { synced: true });
    expect(drafts.unsavedConsultationDraft('p1')).toBeNull();
  });

  it('trusts drafts from before this change for a day only', () => {
    const now = Date.now();
    storage.setItem('mamacare_consult:v1:p1', JSON.stringify({ v: 'v1', savedAt: now - 60_000, data }));
    expect(drafts.unsavedConsultationDraft('p1', now)).not.toBeNull();
    storage.setItem('mamacare_consult:v1:p1', JSON.stringify({ v: 'v1', savedAt: now - 3 * 86400_000, data }));
    expect(drafts.unsavedConsultationDraft('p1', now)).toBeNull();
  });

  it('ignores a damaged draft', () => {
    storage.setItem('mamacare_consult:v1:p1', '{oops');
    expect(drafts.unsavedConsultationDraft('p1')).toBeNull();
  });
});

describe('saved sign-in copy', () => {
  it('a damaged saved profile reads as missing instead of crashing the page', () => {
    storage.setItem('mc_patient', '{broken');
    storage.setItem('mc_doctor', 'undefined');
    expect(auth.getPatientData()).toBeNull();
    expect(auth.getDoctorData()).toBeNull();
  });
});
