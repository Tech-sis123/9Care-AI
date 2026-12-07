import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory push tables
const db = vi.hoisted(() => ({ subs: [] as any[], settings: new Map<string, string>(), seq: 0, broken: false }));
const matches = (row: any, where: any = {}) =>
  Object.entries(where).every(([k, v]: [string, any]) => {
    if (k === 'NOT') return !matches(row, v);
    if (v && typeof v === 'object') {
      if ('in' in v) return v.in.includes(row[k]);
      if ('not' in v) return row[k] !== v.not;
    }
    return row[k] === v;
  });

vi.mock('../src/config/prisma', () => ({
  default: {
    appSetting: {
      findUnique: vi.fn(async ({ where }: any) => (db.settings.has(where.key) ? { key: where.key, value: db.settings.get(where.key) } : null)),
      createMany: vi.fn(async ({ data }: any) => {
        for (const d of data) if (!db.settings.has(d.key)) db.settings.set(d.key, d.value);
        return { count: 1 };
      }),
    },
    pushSubscription: {
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const row = db.subs.find((s) => s.endpoint === where.endpoint);
        if (row) return Object.assign(row, update);
        const n = { id: `s${++db.seq}`, patient_id: null, doctor_id: null, ...create }; // columns default to NULL
        db.subs.push(n);
        return n;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        if (db.broken) throw new Error('relation "push_subscriptions" does not exist');
        return db.subs.filter((s) => matches(s, where));
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        const before = db.subs.length;
        db.subs = db.subs.filter((s) => !matches(s, where));
        return { count: before - db.subs.length };
      }),
      delete: vi.fn(async ({ where }: any) => {
        db.subs = db.subs.filter((s) => s.id !== where.id);
      }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(db.subs.find((s) => s.id === where.id), data)),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const rows = db.subs.filter((s) => matches(s, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      }),
    },
  },
}));

const pushes = vi.hoisted(() => ({ sent: [] as { endpoint: string; payload: any; opts: any }[], gone: new Set<string>() }));
vi.mock('web-push', () => ({
  default: {
    generateVAPIDKeys: vi.fn(() => ({ publicKey: `pub-${Math.random()}`, privateKey: 'priv' })),
    sendNotification: vi.fn(async (sub: any, payload: string, opts: any) => {
      if (pushes.gone.has(sub.endpoint)) throw Object.assign(new Error('Gone'), { statusCode: 410 });
      pushes.sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), opts });
      return { statusCode: 201 };
    }),
  },
}));

import { PUSH_TEXT, pushToDoctors, pushToPatient, removeSubscription, saveSubscription, vapidKeys } from '../src/services/push';
import { subscriptionSchema } from '../src/modules/push/routes';

const sub = (n: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: `k${n}`, auth: `a${n}` } });

beforeEach(() => {
  db.subs = [];
  db.broken = false;
  pushes.sent = [];
  pushes.gone.clear();
});

describe('signing keys', () => {
  it('are created once and reused', async () => {
    const a = await vapidKeys();
    const b = await vapidKeys();
    expect(a.publicKey).toMatch(/^pub-/);
    expect(b).toEqual(a);
    expect(db.settings.size).toBe(1);
  });
});

describe('who gets a notification', () => {
  it('her phone gets her doctor replies; a doctor’s computer gets patient messages', async () => {
    await saveSubscription({ patient_id: 'p1' }, sub('ada-phone'));
    await saveSubscription({ patient_id: 'p2' }, sub('other-phone'));
    await saveSubscription({ doctor_id: 'dA' }, sub('drA-laptop'));
    await saveSubscription({ doctor_id: 'dB' }, sub('drB-phone'));

    expect(await pushToPatient('p1', PUSH_TEXT.patientReply('c1'))).toBe(1);
    expect(pushes.sent.map((p) => p.endpoint)).toEqual([sub('ada-phone').endpoint]);

    pushes.sent = [];
    expect(await pushToDoctors(PUSH_TEXT.doctorNewChat('c1'))).toBe(2); // every doctor with notifications on
    pushes.sent = [];
    expect(await pushToDoctors(PUSH_TEXT.doctorFollowUp('c1'), ['dB'])).toBe(1); // only her doctor
    expect(pushes.sent[0].endpoint).toBe(sub('drB-phone').endpoint);
  });

  it('a shared phone follows whoever signed in last', async () => {
    await saveSubscription({ patient_id: 'p1' }, sub('shared'));
    await saveSubscription({ patient_id: 'p2' }, sub('shared'));
    expect(db.subs).toHaveLength(1);
    expect(await pushToPatient('p1', PUSH_TEXT.patientReply('c1'))).toBe(0);
    expect(await pushToPatient('p2', PUSH_TEXT.patientReply('c2'))).toBe(1);
  });

  it('one phone can get both a patient’s and a doctor’s notifications (a doctor testing both sides)', async () => {
    await saveSubscription({ doctor_id: 'dA' }, sub('her-phone'));
    await saveSubscription({ patient_id: 'p1' }, sub('her-phone')); // signed in as a test patient too
    expect(await pushToDoctors(PUSH_TEXT.doctorNewChat('c1'))).toBe(1);
    expect(await pushToPatient('p1', PUSH_TEXT.patientReply('c1'))).toBe(1);
    // Signing out of the patient side keeps the doctor's notifications
    await removeSubscription({ patient_id: 'p1' }, sub('her-phone').endpoint);
    expect(await pushToPatient('p1', PUSH_TEXT.patientReply('c1'))).toBe(0);
    expect(await pushToDoctors(PUSH_TEXT.doctorNewChat('c2'))).toBe(1);
    // Then the doctor signs out too: the phone is forgotten
    await removeSubscription({ doctor_id: 'dA' }, sub('her-phone').endpoint);
    expect(db.subs).toHaveLength(0);
  });

  it('signing out stops that phone, and only for that person', async () => {
    await saveSubscription({ patient_id: 'p1' }, sub('phone'));
    await removeSubscription({ patient_id: 'p2' }, sub('phone').endpoint); // someone else can't remove it
    expect(db.subs).toHaveLength(1);
    await removeSubscription({ patient_id: 'p1' }, sub('phone').endpoint);
    expect(db.subs).toHaveLength(0);
  });

  it('forgets a phone the push service says is gone', async () => {
    await saveSubscription({ patient_id: 'p1' }, sub('old'));
    await saveSubscription({ patient_id: 'p1' }, sub('new'));
    pushes.gone.add(sub('old').endpoint);
    expect(await pushToPatient('p1', PUSH_TEXT.patientReply('c1'))).toBe(1);
    expect(db.subs.map((s) => s.endpoint)).toEqual([sub('new').endpoint]);
  });

  it('never breaks the chat: a push problem just sends nothing', async () => {
    db.broken = true; // e.g. the SQL has not been run yet
    await expect(pushToPatient('p1', PUSH_TEXT.patientReply('c1'))).resolves.toBe(0);
    await expect(pushToDoctors(PUSH_TEXT.doctorNewChat('c1'))).resolves.toBe(0);
  });
});

describe('what the notification says', () => {
  it('no health details (lock screens), opens the right chat, one per chat', async () => {
    await saveSubscription({ patient_id: 'p1' }, sub('ada'));
    await pushToPatient('p1', PUSH_TEXT.patientReply('c42'));
    const { payload, opts } = pushes.sent[0];
    expect(payload).toEqual({ title: '9Care AI', body: 'A doctor replied to your message. Tap to read.', url: '/chat/c42', tag: 'chat-c42' });
    expect(opts.TTL).toBe(86400);
    expect(opts.vapidDetails.subject).toMatch(/^https:\/\//);
    expect(PUSH_TEXT.doctorNewChat('c42').url).toBe('/provider?tab=chats&chat=c42');
  });
});

describe('subscription from the browser', () => {
  it('accepts a real browser subscription and rejects junk', () => {
    expect(subscriptionSchema.safeParse(sub('x')).success).toBe(true);
    expect(subscriptionSchema.safeParse({ endpoint: 'not a url', keys: { p256dh: 'a', auth: 'b' } }).success).toBe(false);
    expect(subscriptionSchema.safeParse({ endpoint: sub('x').endpoint }).success).toBe(false);
  });
});
