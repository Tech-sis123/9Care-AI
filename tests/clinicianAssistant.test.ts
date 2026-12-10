import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.ANTHROPIC_API_KEY ||= 'test-key';
  process.env.AI_MODEL = 'claude-haiku-5-5';
});
vi.mock('../src/config/prisma', () => ({
  default: { patient: { findMany: vi.fn(), findUnique: vi.fn() } },
}));
vi.mock('../src/config/redis', () => ({ redis: { get: vi.fn().mockResolvedValue(null), set: vi.fn() } }));

import prisma from '../src/config/prisma';
import { providersController } from '../src/modules/providers/controller';
import { aiService, stripCitations } from '../src/services/ai';

const ID = '4695ff12-aaaa-4bbb-8ccc-123456789abc';
const claude = (text: string, stop_reason = 'end_turn') =>
  ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ content: [{ type: 'text', text }], stop_reason }) }) as any;
const sentBody = (fetchMock: any, call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);
const systemText = (body: any) => body.system.map((b: any) => b.text).join('\n');

describe('Clinician Assistant', () => {
  afterEach(() => vi.restoreAllMocks());

  it('puts the locked patient (code in the Patient ID box) into what the AI reads', async () => {
    (prisma.patient.findMany as any).mockResolvedValue([{ id: ID }]);
    (prisma.patient.findUnique as any).mockResolvedValue({
      id: ID,
      name: 'Ada Test',
      age: 31,
      pregnancies: [{ gravidity: 3, parity: 2, current_ega_weeks: 34 }],
      risk_assessments: [{ tier: 'HIGH' }],
      symptoms: [],
      intake_responses: [{ domain: 'medical', question_key: 'hypertension', answer: 'yes' }],
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Summary of Ada.'));
    const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await providersController.askAI({ body: { question: 'Tell me about this patient', patient_id: 'MC-4695FF' } } as any, res, next);
    expect(next).not.toHaveBeenCalled();
    const system = systemText(sentBody(fetchMock));
    expect(system).toMatch(/Attached patient record from 9Care/);
    expect(system).toMatch(/Patient code: MC-4695FF/);
    expect(system).toMatch(/Name: Ada Test/);
    expect(system).toMatch(/medical: hypertension: yes/);
    expect(res.json).toHaveBeenCalledWith({ answer: 'Summary of Ada.', patient_code: 'MC-4695FF' });
  });

  it('works as a general assistant with no patient, without mentioning a patient record', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('The Macafee regimen is ...'));
    await aiService.answerDoctorQuestion('What is the Macafee regimen?');
    expect(systemText(sentBody(fetchMock))).not.toMatch(/Attached patient record/);
  });

  it('a patient named without her code: one line on how to attach her record, never "no access"', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Put her 9Care code ...'));
    await aiService.answerDoctorQuestion("Summarise Ada Test's records on the platform");
    const system = systemText(sentBody(fetchMock));
    expect(system).toMatch(/never say you have no access to hospital or patient records/);
    expect(system).toMatch(/Put her 9Care code \(MC- and 6 characters/);
  });

  it('sends earlier turns so a follow-up about one step makes sense', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Step 2 in detail ...'));
    await aiService.answerDoctorQuestion('Tell me more about step 2', null, [
      { role: 'user', content: 'What do we do for severe pre-eclampsia?' },
      { role: 'assistant', content: 'Management:\n1. ...\n2. Magnesium sulfate ...' },
    ]);
    expect(sentBody(fetchMock).messages).toEqual([
      { role: 'user', content: 'What do we do for severe pre-eclampsia?' },
      { role: 'assistant', content: 'Management:\n1. ...\n2. Magnesium sulfate ...' },
      { role: 'user', content: 'Tell me more about step 2' },
    ]);
  });

  it('gives long answers room, and says so instead of stopping mid-sentence', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Management:\n1. Give', 'max_tokens'));
    const answer = await aiService.answerDoctorQuestion('What do we do for antepartum haemorrhage?');
    expect(sentBody(fetchMock).max_tokens).toBeGreaterThanOrEqual(6000);
    expect(answer).toMatch(/cut short here\. Reply "continue" for the rest/);
  });

  it('removes citation markers unless the doctor asks for sources', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Give MgSO4 [1]. Monitor reflexes [2, 3].'));
    expect(await aiService.answerDoctorQuestion('What do we do for eclampsia?')).toBe('Give MgSO4. Monitor reflexes.');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Give MgSO4 [1].'));
    expect(await aiService.answerDoctorQuestion('What is the source for the MgSO4 regimen?')).toBe('Give MgSO4 [1].');
    expect(stripCitations('BP 160/110 at 34 weeks')).toBe('BP 160/110 at 34 weeks');
  });

  it('gives a clear message, not a crash, when the AI fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 500, headers: new Headers(), text: async () => 'boom' } as any);
    expect(await aiService.answerDoctorQuestion('What is the IPT regimen?')).toMatch(/did not answer in time\. Please ask again/);
  });
});
