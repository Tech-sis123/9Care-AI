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
    expect(sentBody(fetchMock).max_tokens).toBeGreaterThanOrEqual(9000);
    expect(answer).toMatch(/cut short here\. Reply "continue" for the rest/);
  });

  it('removes citation markers unless the doctor asks for sources', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Give MgSO4 [1]. Monitor reflexes [2, 3].'));
    expect(await aiService.answerDoctorQuestion('What do we do for eclampsia?')).toBe('Give MgSO4. Monitor reflexes.');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Give MgSO4 [1].'));
    expect(await aiService.answerDoctorQuestion('What is the source for the MgSO4 regimen?')).toBe('Give MgSO4 [1].');
    expect(stripCitations('BP 160/110 at 34 weeks')).toBe('BP 160/110 at 34 weeks');
  });

  it('a failure is an error with a reason, never an answer (so it is not sent back as conversation)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 500, headers: new Headers(), text: async () => 'boom' } as any);
    await expect(aiService.answerDoctorQuestion('What is the IPT regimen?')).rejects.toMatchObject({
      statusCode: 502,
      message: expect.stringMatching(/not answering right now/),
    });

    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(timeout);
    await expect(aiService.answerDoctorQuestion('What is the IPT regimen?')).rejects.toMatchObject({
      statusCode: 504,
      message: expect.stringMatching(/took too long/),
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('', 'refusal'));
    await expect(aiService.answerDoctorQuestion('What is the IPT regimen?')).rejects.toMatchObject({
      message: expect.stringMatching(/rephrase/),
    });
  });

  it('the controller passes the reason on to the doctor', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 529, headers: new Headers({ 'retry-after': '999' }), text: async () => 'overloaded' } as any);
    const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await providersController.askAI({ body: { question: 'IPT?' } } as any, res, next);
    expect(res.json).not.toHaveBeenCalled();
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 503, message: expect.stringMatching(/busy/) });
  });

  it('thinks more than the patient chat (AI_DOCTOR_EFFORT, default medium), with room for it', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Management: ...'));
    await aiService.answerDoctorQuestion('What do we do for severe pre-eclampsia?');
    const body = sentBody(fetchMock);
    expect(body.output_config).toEqual({ effort: 'medium' });
    expect(body.max_tokens).toBe(6000 + 8000);
  });
});

describe('what the Clinician Assistant is given', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a general question gets the rules only: no off-topic WHO pages or guideline, on the doctor model', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('The Macafee regimen is ...'));
    await aiService.answerDoctorQuestion('What is the Macafee regimen?');
    const body = sentBody(fetchMock);
    expect(body.model).toBe('claude-sonnet-5-5');
    // A declined clinical question is retried on a fallback model in the same call
    expect(body.fallbacks).toBe('default');
    expect(fetchMock.mock.calls[0][1].headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
    // One fixed, cached block: nothing that changes per question
    expect(body.system).toHaveLength(1);
    expect(body.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(systemText(body)).not.toMatch(/FIGO good practice recommendations|Guideline summary for this topic/);
    // "regimen" used to pull in HIV/ART counselling pages, and the AI guessed Macafee was an HIV or malaria treatment
    expect(systemText(body)).not.toMatch(/antiretroviral|\bART\b|INFORM AND COUNSEL ON HIV/);
    expect(systemText(body)).not.toMatch(/high-risk pregnancy criteria/); // only with a patient attached
    expect(body.messages).toEqual([{ role: 'user', content: 'What is the Macafee regimen?' }]);
  });

  it('the anaemia guideline comes only with questions about its topics (anaemia, iron, IPTp, sickle cell...)', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(claude('Management: ...'));
    await aiService.answerDoctorQuestion('How do we treat moderate anaemia at 30 weeks?');
    await aiService.answerDoctorQuestion('What is the IPTp regimen?');
    await aiService.answerDoctorQuestion('What do we do for severe pre-eclampsia?');
    expect(systemText(sentBody(fetchMock, 0))).toMatch(/Guideline summary for this topic[\s\S]*FIGO good practice recommendations on anaemia/);
    expect(systemText(sentBody(fetchMock, 1))).toMatch(/FIGO good practice recommendations on anaemia/);
    expect(systemText(sentBody(fetchMock, 2))).not.toMatch(/FIGO good practice recommendations|Guideline summary for this topic/);
    // The patient chat stays on its own (cheaper) model, without the fallback setting
    fetchMock.mockResolvedValue(claude('Small small meals.'));
    await aiService.answerPatientQuestion({ name: 'Ada' }, 'What can I eat?');
    const patientBody = sentBody(fetchMock, fetchMock.mock.calls.length - 1);
    expect(patientBody.model).toBe('claude-haiku-5-5');
    expect(patientBody).not.toHaveProperty('fallbacks');
  });

  it("her record reads as plain lines: no raw JSON, IDs or the risk engine's inputs; weeks counted from the LMP today", async () => {
    const { doctorPatientRecordText } = await import('../src/services/ai');
    const text = doctorPatientRecordText(
      {
        id: ID,
        patient_code: 'MC-4695FF',
        name: 'Ada Test',
        age: 31,
        pregnancies: [
          {
            id: 'preg-1',
            patient_id: ID,
            lmp_date: new Date('2026-04-10T00:00:00Z'),
            current_ega_weeks: 20,
            gravidity: 3,
            parity: 2,
            genotype: null,
            booked_anc: true,
            vitals_log: [{ date: '2026-12-01T00:00:00.000Z', bp_systolic: 150, bp_diastolic: 100 }],
            important_remarks: 'Previous CS',
          },
        ],
        risk_assessments: [{ id: 'r1', tier: 'HIGH', reasons: ['Previous caesarean section'], engine_version: 'v3', input_snapshot: { secret: 'x' }, created_at: new Date('2026-12-01') }],
        symptoms: [],
        intake_responses: [],
      },
      new Date('2026-12-12T12:00:00Z')
    );
    expect(text).toMatch(/Today's date: 2026-12-12/);
    expect(text).toMatch(/Gestational age: 35 weeks today \(from LMP\)/);
    expect(text).not.toMatch(/current ega weeks: 20/);
    expect(text).toMatch(/Risk tier: HIGH \(Previous caesarean section\), assessed 2026-12-01/);
    expect(text).toMatch(/vitals log: date: 2026-12-01; bp systolic: 150; bp diastolic: 100/);
    expect(text).toMatch(/booked anc: yes/);
    expect(text).not.toMatch(/[{}"]|input_snapshot|input snapshot|engine|preg-1|patient id|genotype/);
    expect(text).toMatch(/high-risk pregnancy criteria/);
  });
});

describe('Clinician Assistant request limits', () => {
  it('accepts short look-ups and pasted case notes; shortens a long earlier answer instead of rejecting the chat', async () => {
    const { askQuestionSchema } = await import('../src/modules/providers/schemas');
    expect(askQuestionSchema.safeParse({ question: 'IPT?' }).success).toBe(true);
    expect(askQuestionSchema.safeParse({ question: 'x'.repeat(5000) }).success).toBe(true);
    const parsed = askQuestionSchema.parse({
      question: 'continue',
      history: [
        { role: 'user', content: 'Management of APH?' },
        { role: 'assistant', content: 'y'.repeat(60000) },
      ],
    });
    expect(parsed.history![1].content.length).toBe(40000);
  });

  it('the doctor screen keeps the resent conversation under the size limit, newest turns first', async () => {
    const { doctorChatHistory, doctorAiErrorText } = await import('../frontend/src/lib/doctorAi.js');
    const messages = [
      { role: 'ai', text: 'Hello, Doctor.' }, // greeting: not a turn
      ...Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'ai' : 'user', turn: `${i}:${'z'.repeat(39000)}` })),
      { role: 'ai', text: 'The AI took too long.' }, // an error: not a turn
      { role: 'user', turn: 'other patient', pid: 'MC-ABCDEF' },
    ];
    const history = doctorChatHistory(messages, undefined);
    expect(history.length).toBe(7); // 7 x 39 KB fits under 300 KB; the oldest are dropped
    expect(history.at(-1)!.content.startsWith('11:')).toBe(true);
    expect(history.every((t) => !t.content.includes('other patient'))).toBe(true);
    expect(doctorAiErrorText({ response: { status: 504, data: { error: 'The AI took too long to answer.' } } })).toBe('The AI took too long to answer.');
    expect(doctorAiErrorText({ response: { status: 400, data: { error: 'validation_failed', issues: [{ message: 'Please type a question' }] } } })).toBe('Please type a question');
    expect(doctorAiErrorText({ response: { status: 413, data: {} } })).toMatch(/grown too long/);
  });
});
