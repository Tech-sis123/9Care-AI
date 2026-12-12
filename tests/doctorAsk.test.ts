import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/config/prisma', () => ({
  default: {
    patient: { findMany: vi.fn(), findUnique: vi.fn() },
  },
}));
vi.mock('../src/config/redis', () => ({ redis: { get: vi.fn().mockResolvedValue(null), set: vi.fn() } }));

import prisma from '../src/config/prisma';
import { findPatientCode, resolvePatientRef, providersController } from '../src/modules/providers/controller';
import { aiService, intakeAnswersText, DOCTOR_RULES } from '../src/services/ai';

const ID = '4695ff12-aaaa-4bbb-8ccc-123456789abc';

describe('doctor AI: finding the patient', () => {
  beforeEach(() => vi.clearAllMocks());

  it('finds an MC code written in the question', () => {
    expect(findPatientCode('Tell me about this patient MC-4695FF')).toBe('MC-4695FF');
    expect(findPatientCode('summarise mc4695ff please')).toBe('MC-4695FF');
    expect(findPatientCode('What is the MgSO4 regimen?')).toBeNull();
  });

  it('resolves a code to her ID, and a UUID as is', async () => {
    (prisma.patient.findMany as any).mockResolvedValue([{ id: ID }]);
    expect(await resolvePatientRef('MC-4695FF')).toBe(ID);
    expect((prisma.patient.findMany as any).mock.calls[0][0].where).toEqual({ id: { startsWith: '4695ff' } });
    expect(await resolvePatientRef(ID.toUpperCase())).toBe(ID);
  });

  it('says clearly when a code matches nobody or more than one patient', async () => {
    (prisma.patient.findMany as any).mockResolvedValueOnce([]);
    await expect(resolvePatientRef('MC-000000')).rejects.toMatchObject({ statusCode: 404 });
    (prisma.patient.findMany as any).mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }]);
    await expect(resolvePatientRef('MC-4695FF')).rejects.toMatchObject({ statusCode: 409 });
    await expect(resolvePatientRef('not a code')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('loads her record, including onboarding answers, when the code is only in the question', async () => {
    (prisma.patient.findMany as any).mockResolvedValue([{ id: ID }]);
    (prisma.patient.findUnique as any).mockResolvedValue({ id: ID, name: 'Test', intake_responses: [] });
    const spy = vi.spyOn(aiService, 'answerDoctorQuestion').mockResolvedValue('Summary.');
    const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await providersController.askAI({ body: { question: 'Tell me about this patient MC-4695FF' } } as any, res, next);
    expect(next).not.toHaveBeenCalled();
    expect((prisma.patient.findUnique as any).mock.calls[0][0].include.intake_responses).toBeTruthy();
    expect(spy.mock.calls[0][1]).toMatchObject({ id: ID, patient_code: 'MC-4695FF' });
    expect(res.json).toHaveBeenCalledWith({ answer: 'Summary.', patient_code: 'MC-4695FF' });
  });
});

describe('doctor AI: what it is told', () => {
  it('lists her onboarding answers by section', () => {
    const text = intakeAnswersText([
      { domain: 'medical', question_key: 'drug_allergy', answer: 'yes' },
      { domain: 'medical', question_key: 'allergy_details', answer: 'Penicillin' },
      { domain: 'obstetric', question_key: 'child_0_delivery_mode', answer: 'cs' },
      { domain: 'systems', question_key: 'systems_symptoms', answer: '' },
    ]);
    expect(text).toBe('- medical: allergy details: Penicillin; drug allergy: yes\n- obstetric: child 0 delivery mode: cs');
    expect(intakeAnswersText([])).toMatch(/None recorded/);
  });

  it("follows Dr. Delight's rules for the Clinician Assistant", () => {
    // Textbook questions answered straight away, not turned into a dose discussion or a question back
    expect(DOCTOR_RULES).toMatch(/Do not ask what they mean, do not say you cannot identify it, and do not talk about doses unless the question is about a drug/);
    // Management by protocol, with full drug details and no guessed doses
    expect(DOCTOR_RULES).toMatch(/name, dose, route, frequency, duration and what to watch for/);
    expect(DOCTOR_RULES).toMatch(/dose: per unit protocol/);
    expect(DOCTOR_RULES).toMatch(/general practice, not standard protocol/);
    expect(DOCTOR_RULES).toMatch(/Skip causes and diagnosis unless asked/);
    // No references unless asked; never talk about how it works; no comments on missing patient data
    expect(DOCTOR_RULES).toMatch(/Do not give references unless asked/);
    expect(DOCTOR_RULES).toMatch(/Do not mention documents, sources, context or how you work/);
    expect(DOCTOR_RULES).toMatch(/do not comment on what is missing/);
    // Shorter rules: easier for the model to follow
    expect(DOCTOR_RULES.length).toBeLessThan(2600);
  });

});
