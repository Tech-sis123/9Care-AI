import { describe, it, expect, vi, beforeEach } from 'vitest';

// In-memory stand-in for the tables the chat uses
const db = vi.hoisted(() => ({
  patients: new Map<string, any>(),
  doctors: [] as any[],
  conversations: new Map<string, any>(),
  messages: [] as any[],
  // Devices where a push notification was delivered: { patient_id, last_success_at }
  pushSubs: [] as any[],
  seq: 0,
}));

const matches = (row: any, where: any = {}): boolean =>
  Object.entries(where).every(([k, v]: [string, any]) => {
    if (k === 'OR') return v.some((w: any) => matches(row, w));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v) return row[k] !== v.not;
      if ('lt' in v) return row[k] < v.lt;
      if ('gte' in v) return row[k] >= v.gte;
    }
    return row[k] === v;
  });

vi.mock('../src/config/prisma', () => {
  const conv = {
    create: vi.fn(async ({ data }: any) => {
      const id = `c${++db.seq}`;
      const row = { id, doctor_id: null, status: 'open', created_at: new Date(), patient_read_at: null, doctor_read_at: null, patient_notified_at: null, doctor_notified_at: null, reminder_sent_at: null, last_doctor_message_at: null, last_patient_message_at: null, summary: null, ...data };
      delete row.messages;
      db.conversations.set(id, row);
      for (const m of data.messages.create) db.messages.push({ id: `m${++db.seq}`, conversation_id: id, ...m });
      return { ...row, messages: db.messages.filter((m) => m.conversation_id === id) };
    }),
    findFirst: vi.fn(async ({ where, include }: any) => {
      const row = [...db.conversations.values()].find((c) => matches(c, where));
      if (!row) return null;
      return include ? { ...row, doctor: null, messages: db.messages.filter((m) => m.conversation_id === row.id) } : row;
    }),
    findUnique: vi.fn(async ({ where, include, select }: any) => {
      const row = db.conversations.get(where.id);
      if (!row) return null;
      const extra: any = {};
      if (include?.messages) extra.messages = db.messages.filter((m) => m.conversation_id === row.id);
      if (include?.patient || select?.patient) extra.patient = db.patients.get(row.patient_id);
      return { ...row, ...extra };
    }),
    findMany: vi.fn(async ({ where }: any) => [...db.conversations.values()].filter((c) => matches(c, where)).map((c) => ({ ...c, patient: db.patients.get(c.patient_id), messages: [] }))),
    count: vi.fn(async ({ where }: any) => [...db.conversations.values()].filter((c) => matches(c, where)).length),
    update: vi.fn(async ({ where, data }: any) => Object.assign(db.conversations.get(where.id), data)),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const rows = [...db.conversations.values()].filter((c) => matches(c, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
  };
  const client: any = {
    chatConversation: conv,
    chatMessage: { create: vi.fn(async ({ data }: any) => { const m = { id: `m${++db.seq}`, ...data }; db.messages.push(m); return m; }) },
    patient: { findUnique: vi.fn(async ({ where }: any) => db.patients.get(where.id) ?? null) },
    pushSubscription: { count: vi.fn(async ({ where }: any) => db.pushSubs.filter((s) => matches(s, where)).length) },
    doctor: {
      findMany: vi.fn(async () => db.doctors),
      findUnique: vi.fn(async ({ where }: any) => db.doctors.find((d) => d.id === where.id) ?? null),
    },
  };
  client.$transaction = vi.fn(async (ops: any[]) => Promise.all(ops));
  return { default: client };
});

const sent = vi.hoisted(() => ({ sms: [] as { to: string; sms: string }[], wa: [] as { to: string; message: string }[], waReady: false }));
vi.mock('../src/services/termii', () => ({ termiiService: { sendSMS: vi.fn(async (p: any) => { sent.sms.push(p); return { message_id: 'x' }; }) } }));
vi.mock('../src/services/whatsapp', () => ({
  whatsappService: { sendMessage: vi.fn(async (p: any) => { if (!sent.waReady) return { message_id: null }; sent.wa.push(p); return { message_id: 'w' }; }) },
}));
vi.mock('../src/services/ai', () => ({ aiChat: vi.fn(async () => 'Summary.'), groqChat: vi.fn(async () => 'Summary.') }));
const emails = vi.hoisted(() => [] as { to: string; subject: string }[]);
// Notifications on phones and computers (web push), recorded
const pushed = vi.hoisted(() => [] as { to: string; body: string; url: string }[]);
vi.mock('../src/services/push', async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    pushToPatient: vi.fn(async (patientId: string, m: any) => { pushed.push({ to: `patient:${patientId}`, body: m.body, url: m.url }); return 1; }),
    pushToDoctors: vi.fn(async (m: any, ids?: string[]) => { pushed.push({ to: ids ? `doctors:${ids.join(',')}` : 'doctors:all', body: m.body, url: m.url }); return 1; }),
  };
});
vi.mock('../src/services/brevo', () => ({ brevoService: { sendEmail: vi.fn(async (p: any) => { emails.push(p); return { message_id: 'e' }; }) } }));

import { chatController } from '../src/modules/chat/controller';
import { messageSchema } from '../src/modules/chat/routes';
import { broadcastRecipients, processChatNotifications, PATIENT_REPLY_TEXT, PUSH_GRACE_MINUTES, REMINDER_MINUTES } from '../src/modules/chat/service';

const mockRes = () => {
  const res: any = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
};
const call = async (fn: any, user: any, params: any = {}, body: any = undefined) => {
  const res = mockRes();
  const next = vi.fn();
  await fn({ user, params, body: body && messageSchema.parse(body) } as any, res, next);
  await new Promise((r) => setTimeout(r, 25)); // let background notifications (several recipients) finish
  return { res, next, json: res.json.mock.calls[0]?.[0], error: next.mock.calls[0]?.[0] };
};
const patient = { id: 'p1', role: 'patient' };
const drA = { id: 'dA', role: 'doctor' };
const drB = { id: 'dB', role: 'doctor' };
const minutesAgo = (n: number) => new Date(Date.now() - n * 60 * 1000);

beforeEach(() => {
  db.patients.clear();
  db.conversations.clear();
  db.messages.length = 0;
  db.pushSubs.length = 0;
  sent.sms.length = 0;
  sent.wa.length = 0;
  sent.waReady = false;
  emails.length = 0;
  pushed.length = 0;
  db.patients.set('p1', { id: 'p1', name: 'Ada', phone_number: '+2348012345678', ai_consent_at: new Date(), last_seen_at: new Date() });
  db.doctors = [
    { id: 'dA', name: 'Morin', phone_number: '+2348034027044', email: 'morin@example.com' },
    { id: 'dB', name: 'Okafor', phone_number: '+2347064233429', email: 'okafor@example.com' },
  ];
});

describe('chat with a doctor', () => {
  it('needs her agreement before the first message', async () => {
    db.patients.get('p1').ai_consent_at = null;
    const { error } = await call(chatController.start, patient, {}, { body: 'I have a headache' });
    expect(error.statusCode).toBe(403);
    expect(db.conversations.size).toBe(0);
  });

  it('sends a new question to every doctor and tells her a doctor will reply soon', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'I have a headache' });
    expect(json.conversation.messages.map((m: any) => m.sender)).toEqual(['patient', 'system']);
    expect(json.conversation.messages[1].body).toMatch(/doctor will reply soon/);
    // WhatsApp not connected: SMS to both doctors and the third broadcast contact (Delight), a link and no health details
    expect(sent.sms.map((s) => s.to).sort()).toEqual(['+2347064233429', '+2348034027044', '+2348183771600']);
    expect(sent.sms[0].sms).toMatch(/A patient needs help on 9Care.*\/provider\?tab=chats&chat=/);
    expect(sent.sms[0].sms).not.toMatch(/headache/);
  });

  it('reaches doctors by SMS and email, and WhatsApp too when the clinic WhatsApp is connected', async () => {
    await call(chatController.start, patient, {}, { body: 'Hello' });
    expect(sent.sms).toHaveLength(3);
    expect(emails.map((e) => e.to).sort()).toEqual(['delightigbinomwanhia@gmail.com', 'morin@example.com', 'okafor@example.com']);
    expect(sent.wa).toHaveLength(0);
    sent.sms.length = 0;
    sent.waReady = true;
    await call(chatController.start, patient, {}, { body: 'Hello again' });
    expect(sent.wa).toHaveLength(3);
    expect(sent.sms).toHaveLength(3);
  });

  it('gives the chat to the first doctor who replies; the second is turned away', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'Hello' });
    const id = json.conversation.id;
    const first = await call(chatController.replyAsDoctor, drA, { id }, { body: 'Hello, I am Dr Morin' });
    expect(first.res.status).toHaveBeenCalledWith(201);
    const second = await call(chatController.replyAsDoctor, drB, { id }, { body: 'Hi' });
    expect(second.error.statusCode).toBe(409);
    expect(db.conversations.get(id).doctor_id).toBe('dA');
    // It leaves the other doctor's list, and they can't open it
    const list = await call(chatController.listForDoctor, drB);
    expect(list.json.waiting).toHaveLength(0);
    expect(list.json.mine).toHaveLength(0);
    expect((await call(chatController.getForDoctor, drB, { id })).error.statusCode).toBe(403);
  });

  it("tells her by SMS only when she isn't on the app, once until she reads it", async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'Hello' });
    const id = json.conversation.id;
    sent.sms.length = 0;
    // On the app: the reply shows live, no SMS
    await call(chatController.replyAsDoctor, drA, { id }, { body: 'Reply 1' });
    expect(sent.sms).toHaveLength(0);
    // She left: the minute job sends one message
    db.patients.get('p1').last_seen_at = minutesAgo(10);
    await processChatNotifications();
    expect(sent.sms).toEqual([{ to: '+2348012345678', sms: PATIENT_REPLY_TEXT(`http://localhost:5173/chat/${id}`) }]);
    // More replies before she reads: no more messages
    await call(chatController.replyAsDoctor, drA, { id }, { body: 'Reply 2' });
    await processChatNotifications();
    expect(sent.sms).toHaveLength(1);
    // She reads it, leaves again, gets a new reply: one new message
    await call(chatController.getMine, patient, { id });
    expect(db.conversations.get(id).patient_notified_at).toBeNull();
    await call(chatController.replyAsDoctor, drA, { id }, { body: 'Reply 3' });
    expect(sent.sms).toHaveLength(2);
  });

  it('does not pay for SMS while a push that reached her phone is still within the grace period', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'Hello' });
    const id = json.conversation.id;
    sent.sms.length = 0;
    db.patients.get('p1').last_seen_at = minutesAgo(10); // she is away
    // The doctor replies 30 minutes ago and the push reached her phone
    const replyAt = minutesAgo(30);
    await call(chatController.replyAsDoctor, drA, { id }, { body: 'Reply' });
    db.conversations.get(id).last_doctor_message_at = replyAt;
    db.conversations.get(id).patient_notified_at = null;
    sent.sms.length = 0;
    db.pushSubs.push({ patient_id: 'p1', last_success_at: minutesAgo(29) });
    await processChatNotifications();
    expect(sent.sms).toHaveLength(0);
    // Still unread after the grace period: now the SMS goes
    db.conversations.get(id).patient_read_at = minutesAgo(PUSH_GRACE_MINUTES + 30); // last read before the reply
    db.conversations.get(id).last_doctor_message_at = minutesAgo(PUSH_GRACE_MINUTES + 1);
    db.pushSubs[0].last_success_at = minutesAgo(PUSH_GRACE_MINUTES);
    await processChatNotifications();
    expect(sent.sms).toHaveLength(1);
  });

  it('sends the SMS as before when no push reached her', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'Hello' });
    const id = json.conversation.id;
    db.patients.get('p1').last_seen_at = minutesAgo(10);
    sent.sms.length = 0;
    // A device that last got a push before this reply does not count
    db.pushSubs.push({ patient_id: 'p1', last_success_at: minutesAgo(60) });
    await call(chatController.replyAsDoctor, drA, { id }, { body: 'Reply' });
    await processChatNotifications();
    expect(sent.sms).toHaveLength(1);
  });

  it('tells only her doctor about a follow-up, once until they read it', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'Hello' });
    const id = json.conversation.id;
    await call(chatController.replyAsDoctor, drA, { id }, { body: 'Hi' });
    sent.sms.length = 0;
    await call(chatController.sendMine, patient, { id }, { body: 'Follow-up 1' });
    await call(chatController.sendMine, patient, { id }, { body: 'Follow-up 2' });
    expect(sent.sms.map((s) => s.to)).toEqual(['+2348034027044']);
  });

  it('closing makes the chat read-only for her and removes it from doctors', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'Hello' });
    const id = json.conversation.id;
    expect((await call(chatController.closeAsDoctor, drA, { id })).error.statusCode).toBe(404); // not her doctor yet
    await call(chatController.replyAsDoctor, drA, { id }, { body: 'Hi' });
    await call(chatController.closeAsDoctor, drA, { id });
    expect(db.conversations.get(id).status).toBe('closed');
    expect((await call(chatController.sendMine, patient, { id }, { body: 'One more' })).error.statusCode).toBe(409);
    expect((await call(chatController.getForDoctor, drA, { id })).error.statusCode).toBe(404);
  });

  it('reminds doctors once when nobody picks a message up', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'Hello' });
    db.conversations.get(json.conversation.id).created_at = minutesAgo(REMINDER_MINUTES + 1);
    sent.sms.length = 0;
    expect((await processChatNotifications()).reminders).toBe(1);
    expect(sent.sms[0].sms).toMatch(/still waiting/);
    expect((await processChatNotifications()).reminders).toBe(0);
  });

  it('notifies phones and computers for every message in the chat', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'I have a headache' });
    const id = json.conversation.id;
    // New chat: every doctor with notifications on, straight to the chat, no health details
    expect(pushed).toEqual([{ to: 'doctors:all', body: expect.stringMatching(/waiting for a doctor/), url: `/provider?tab=chats&chat=${id}` }]);
    expect(JSON.stringify(pushed)).not.toMatch(/headache/);
    pushed.length = 0;
    // Doctor replies: her phone, even while she is on the app (her phone hides it if this chat is open)
    await call(chatController.replyAsDoctor, drA, { id }, { body: 'Hello' });
    expect(pushed).toEqual([{ to: 'patient:p1', body: 'A doctor replied to your message. Tap to read.', url: `/chat/${id}` }]);
    pushed.length = 0;
    // Her follow-ups: only her doctor, every message (unlike SMS, which is once until read)
    await call(chatController.sendMine, patient, { id }, { body: 'Follow-up 1' });
    await call(chatController.sendMine, patient, { id }, { body: 'Follow-up 2' });
    expect(pushed.map((p) => p.to)).toEqual(['doctors:dA', 'doctors:dA']);
  });

  it('reminds doctors by notification too when nobody picks a message up', async () => {
    const { json } = await call(chatController.start, patient, {}, { body: 'Hello' });
    db.conversations.get(json.conversation.id).created_at = minutesAgo(REMINDER_MINUTES + 1);
    pushed.length = 0;
    await processChatNotifications();
    expect(pushed).toEqual([{ to: 'doctors:all', body: expect.stringMatching(/30 minutes/), url: expect.stringContaining(json.conversation.id) }]);
  });

  it('limits how many new chats she can start in an hour', async () => {
    for (let i = 0; i < 5; i++) await call(chatController.start, patient, {}, { body: `Question ${i}` });
    expect((await call(chatController.start, patient, {}, { body: 'Another' })).error.statusCode).toBe(429);
  });

  it('rejects an empty message', () => {
    expect(messageSchema.safeParse({ body: '   ' }).success).toBe(false);
  });
});

describe('broadcast contacts from the chat spec', () => {
  it('always included, one message per person when they already have a doctor account', () => {
    const list = broadcastRecipients([
      { phone_number: '08034027044', email: 'okafor@clinic.ng' }, // Okafor Wealth's number, another email
      { phone_number: null, email: 'MaureenEtuonovbe@gmail.com' }, // Maureen's account, no phone saved
      { phone_number: '+2348011111111', email: 'other@example.com' },
    ]);
    expect(list).toEqual([
      { phone_number: '08034027044', email: 'okafor@clinic.ng' },
      { phone_number: '+2347064233429', email: 'MaureenEtuonovbe@gmail.com' },
      { phone_number: '+2348011111111', email: 'other@example.com' },
      { phone_number: '+2348183771600', email: 'delightigbinomwanhia@gmail.com' },
    ]);
    expect(broadcastRecipients([])).toHaveLength(3);
  });
});
