import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/config/prisma', () => ({
  default: {
    patient: { findUnique: vi.fn() },
    appointment: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  },
}));
vi.mock('../src/services/termii', () => ({ termiiService: { sendSMS: vi.fn().mockResolvedValue({ message_id: 's' }) } }));
vi.mock('../src/config/redis', () => ({ redis: { get: vi.fn().mockResolvedValue(null), set: vi.fn() } }));

import prisma from '../src/config/prisma';
import { termiiService } from '../src/services/termii';
import { bookNextVisit, nextVisitDate, nextVisitSchema } from '../src/modules/appointments/nextVisit';
import { appointmentsController } from '../src/modules/appointments/controller';
import { generatePreConsultSummary, symptomHistoryText } from '../src/services/summary-generator';
import { hasLessonContent } from '../src/modules/education/stages';
import { patientAlertText } from '../src/modules/symptoms/alertText';

const mockRes = () => {
  const res: any = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
};

describe('book next visit (doctor)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('works out the date from 1, 2 or 4 weeks, or typed weeks/days, at the clinic time in Lagos', () => {
    // 22:30 UTC is 23:30 in Lagos, still 29 Nov
    const now = new Date('2026-11-29T22:30:00Z');
    expect(nextVisitDate({ weeks: 2, time: '09:00' }, now).toISOString()).toBe('2026-12-13T08:00:00.000Z'); // 9:00 Lagos
    expect(nextVisitDate({ days: 3, time: '10:30' }, now).toISOString()).toBe('2026-12-02T09:30:00.000Z');
    // 23:30 UTC is 00:30 the next day in Lagos: count from the Lagos date
    expect(nextVisitDate({ weeks: 1, time: '09:00' }, new Date('2026-11-29T23:30:00Z')).toISOString()).toBe('2026-12-07T08:00:00.000Z');
  });

  it('accepts weeks or days (not both), within limits', () => {
    expect(nextVisitSchema.safeParse({ weeks: 4 }).success).toBe(true);
    expect(nextVisitSchema.parse({ days: '10' })).toEqual({ days: 10, time: '09:00' });
    expect(nextVisitSchema.safeParse({}).success).toBe(false);
    expect(nextVisitSchema.safeParse({ weeks: 1, days: 2 }).success).toBe(false);
    expect(nextVisitSchema.safeParse({ weeks: 30 }).success).toBe(false);
    expect(nextVisitSchema.safeParse({ weeks: 2, time: '9am' }).success).toBe(false);
  });

  it('books a new visit, or moves her upcoming one, and texts her the date', async () => {
    vi.mocked(prisma.patient.findUnique).mockResolvedValue({ id: 'p1', name: 'Ada', phone_number: '+2348012345678' } as any);
    vi.mocked(prisma.appointment.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.appointment.create).mockImplementation(async ({ data }: any) => ({ id: 'a1', ...data }));
    const res = mockRes();
    const next = vi.fn();
    await bookNextVisit({ user: { id: 'dA' }, params: { id: 'p1' }, body: nextVisitSchema.parse({ weeks: 2 }) } as any, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
    expect(vi.mocked(prisma.appointment.create).mock.calls[0][0].data).toMatchObject({ patient_id: 'p1', doctor_id: 'dA', status: 'booked' });
    expect(vi.mocked(termiiService.sendSMS).mock.calls[0][0].sms).toMatch(/Your next clinic visit is on/);

    vi.mocked(prisma.appointment.findFirst).mockResolvedValue({ id: 'a0', status: 'booked' } as any);
    vi.mocked(prisma.appointment.update).mockImplementation(async ({ data }: any) => ({ id: 'a0', ...data }));
    const res2 = mockRes();
    await bookNextVisit({ user: { id: 'dA' }, params: { id: 'p1' }, body: nextVisitSchema.parse({ days: 5 }) } as any, res2, vi.fn());
    expect(res2.json.mock.calls[0][0].moved).toBe(true);
    expect(prisma.appointment.create).toHaveBeenCalledTimes(1);
  });
});

describe('patients book only their first visit', () => {
  it('turns away a new booking once she has had or booked a visit', async () => {
    vi.mocked(prisma.appointment.findFirst).mockResolvedValue({ id: 'old' } as any);
    const next = vi.fn();
    await appointmentsController.createAppointment(
      { user: { id: 'p1' }, headers: { 'idempotency-key': 'k1' }, body: { doctor_id: 'd', slot_start: '2026-12-10T09:00:00Z' } } as any,
      mockRes(),
      next
    );
    expect(next.mock.calls[0][0].statusCode).toBe(409);
    expect(next.mock.calls[0][0].message).toMatch(/clinic books your next visits/);
  });
});

describe('reported symptoms are history, with dates', () => {
  const now = new Date('2026-11-29T12:00:00Z');

  it('says when each was reported instead of "presenting with"', () => {
    const text = symptomHistoryText(
      [
        { symptom_key: 'severe_headache', severity: 'severe', reported_at: new Date('2026-11-27T08:00:00Z') },
        { symptom_key: 'abdominal_pain', severity: 'mild', reported_at: new Date('2026-11-29T08:00:00Z') },
      ],
      now
    );
    expect(text).toBe('severe headache (severe), reported 27 Nov 2026, 2 days ago; abdominal pain (mild), reported 29 Nov 2026, today');
    expect(symptomHistoryText([], now)).toBe('None reported');
  });

  it('consult summary: important remarks first, then age, history spelled out, past symptoms', () => {
    const s = generatePreConsultSummary({
      name: 'Ada',
      age: 30,
      gravidity: 3,
      parity: 2,
      children_alive: 2,
      ega_weeks: 22,
      recent_symptoms: [{ symptom_key: 'severe_headache', reported_at: new Date(Date.now() - 2 * 86400000) }],
      chronic_conditions: [],
      risk_tier: 'HIGH',
      bp_systolic: null,
      bp_diastolic: null,
      important_remarks: 'Allergic to penicillin',
      obstetric_history: ['Previous C-section x2', '1 miscarriage'],
    });
    expect(s.startsWith('IMPORTANT: Allergic to penicillin.')).toBe(true);
    expect(s).toContain('age 30');
    expect(s).toContain('History: Previous C-section x2; 1 miscarriage.');
    expect(s).toContain('Previously reported symptoms: severe headache');
    expect(s).not.toContain('Presenting with');
  });

  it("the patient's alert names what she reported in plain words only", () => {
    expect(patientAlertText(['vaginal_bleeding', 'severe_headache'])).toBe(
      '9Care AI: You reported vaginal bleeding and severe headache. This needs urgent care. Please go to the nearest hospital now. Your doctor has been told.'
    );
  });
});

describe('lessons with nothing to read or watch', () => {
  it('are hidden from patients', () => {
    expect(hasLessonContent({ video_url: null, body: '   ', transcript: null })).toBe(false);
    expect(hasLessonContent({ body: 'Eat beans.' })).toBe(true);
    expect(hasLessonContent({ video_url: 'https://youtu.be/x' })).toBe(true);
  });
});
