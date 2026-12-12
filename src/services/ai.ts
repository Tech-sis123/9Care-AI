import { env } from '../config/env';
import { logger } from '../utils/logger';
import { riskGuidelineText } from '../modules/risk/conditions';
import { doctorGuidanceText, patientGuidanceText } from './clinicalGuidance';
import { examplesFor, examplesPromptText, guidanceFor, guidancePromptText } from './knowledge';
import { deliverySummary } from '../utils/delivery';
import { symptomHistoryText } from './summary-generator';
import { calculateEGAWeeks } from './ega-calculator';
import { toPlainText } from '../utils/plainText';
import { AppError } from '../utils/errors';

/** Tells the model she has already delivered, so it answers about postpartum care, not pregnancy weeks. */
function deliveryContext(pregnancy: any): string {
  const delivery = deliverySummary(pregnancy);
  if (!delivery.delivered) return '';
  const parts = [
    `- Delivered on ${delivery.delivery_date} (${delivery.postpartum?.label}). She is no longer pregnant: answer about postpartum recovery and newborn care, not gestational age.`,
    `- Delivery: ${delivery.mode_label || 'mode not given'}; baby: ${delivery.outcome_label || 'not given'}; complications: ${delivery.complications.map((c) => c.label).join(', ') || 'none'}.`,
  ];
  if (delivery.outcome === 'stillbirth') parts.push('- Her baby died at birth. Be especially gentle and do not give newborn-care tips.');
  return parts.join('\n');
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface ChatOptions {
  /** Used by OpenAI-style models only; Claude Haiku 5.5 takes no temperature */
  temperature: number;
  /** Tokens for the visible answer; reasoning models get extra room for their hidden thinking */
  maxTokens: number;
  model?: string;
  json?: boolean;
  /** Retries after a rate limit (429) or overload (529), waiting as long as the provider asks (up to maxWaitSeconds each time) */
  retries?: number;
  maxWaitSeconds?: number;
  /** Per-attempt time limit (default REQUEST_TIMEOUT_MS) */
  timeoutMs?: number;
  /** Claude only: how much it thinks before answering (default AI_EFFORT) */
  effort?: AiEffort;
  /** Claude only: tokens allowed for thinking on top of maxTokens (default by effort) */
  thinkingHeadroom?: number;
}

export type AiEffort = 'low' | 'medium' | 'high';

/** A reply, and whether it stopped because it hit the token limit */
export interface AiReply {
  text: string;
  cutShort: boolean;
}

// Live requests: ride out a short rate-limit spike rather than show the patient an error
const LIVE_RETRY = { retries: 2, maxWaitSeconds: 15 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const aiKey = () => env.AI_API_KEY || env.GROQ_API_KEY;
const onGroq = () => /api\.groq\.com/.test(env.AI_BASE_URL);
/** Claude models go to Anthropic's API; everything else to the OpenAI-style API (Groq by default). */
export const isClaudeModel = (model: string) => /^claude/i.test(model);

/** True when the key for this model's provider (default: the configured model) is set */
export const aiConfigured = (model: string = env.AI_MODEL) =>
  isClaudeModel(model)
    ? !!env.ANTHROPIC_API_KEY
    : !!aiKey() && aiKey() !== 'your_groq_api_key_here';

/**
 * Models whose safety filters can decline a request and that take Anthropic's server-side fallback:
 * a wrongly declined clinical question is answered by a fallback model in the same call instead of failing.
 * (Claude Haiku 5.5 has no server-side fallback.)
 */
const takesServerFallback = (model: string) => /^claude-(sonnet-5-5|opus-5-5|opus-5|fable-5)/.test(model);
const REQUEST_TIMEOUT_MS = 60000;
// Room for Claude's thinking, which counts toward max_tokens, on top of the visible answer.
// Higher effort thinks longer, so it gets more room; otherwise thinking eats into the answer and cuts it short.
const THINKING_HEADROOM_TOKENS: Record<AiEffort, number> = { low: 1024, medium: 3072, high: 6144 };

/** Sends the request, retrying after rate limits (429) and overload (529) as long as the provider asks. */
async function postWithRetry(url: string, headers: Record<string, string>, body: unknown, opts: ChatOptions): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      // A stalled connection would otherwise leave the patient waiting forever
      signal: AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
    if ((response.status === 429 || response.status === 529) && attempt < (opts.retries ?? 0)) {
      const header = response.headers.get('retry-after');
      const wait = header !== null && header.trim() !== '' && !Number.isNaN(Number(header)) ? Number(header) : 10;
      // A long wait means a daily limit, not a short spike: fail now rather than retry for nothing
      if (wait <= (opts.maxWaitSeconds ?? 120)) {
        await sleep(wait * 1000 + 500);
        continue;
      }
    }
    if (!response.ok) {
      throw new Error(`AI API responded with status ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
    return response.json();
  }
}

/**
 * Claude (Anthropic Messages API).
 * - System messages go in the top-level `system`; the first one (the standing rules) is cached,
 *   so a long fixed prompt is only paid for in full once every few minutes.
 * - No temperature: Claude Haiku 5.5 takes no sampling settings, so tone and length are set in the prompts.
 * - Thinking is on by default and counts toward max_tokens, so the limit gets extra room for it.
 */
async function claudeChat(messages: ChatMessage[], opts: ChatOptions, model: string): Promise<AiReply> {
  const systemTexts = messages.filter((m) => m.role === 'system').map((m) => m.content);
  if (opts.json) systemTexts.push('Reply with one JSON object only: no code fences, no text before or after it.');
  const system = systemTexts.map((text, i) => ({
    type: 'text',
    text,
    ...(i === 0 ? { cache_control: { type: 'ephemeral' } } : {}),
  }));

  // Claude needs turns that alternate, start with her message and end with her message
  const turns: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.content += `\n\n${m.content}`;
    else turns.push({ role: m.role, content: m.content });
  }
  while (turns.length && turns[0].role !== 'user') turns.shift();
  while (turns.length && turns[turns.length - 1].role !== 'user') turns.pop();
  if (!turns.length) return { text: '', cutShort: false };

  const started = Date.now();
  const effort = opts.effort ?? env.AI_EFFORT;
  const fallback = takesServerFallback(model);
  const data = await postWithRetry(
    `${env.ANTHROPIC_BASE_URL.replace(/\/+$/, '')}/v1/messages`,
    {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
    },
    {
      model,
      max_tokens: opts.maxTokens + (opts.thinkingHeadroom ?? THINKING_HEADROOM_TOKENS[effort]),
      ...(system.length ? { system } : {}),
      messages: turns,
      output_config: { effort },
      ...(fallback ? { fallbacks: 'default' } : {}),
    },
    opts
  );

  if (data?.stop_reason === 'refusal') {
    // Safety filters declined it; callers show their own fallback message
    throw new Error('AI declined to answer (stop_reason: refusal)');
  }
  const text = (Array.isArray(data?.content) ? data.content : [])
    .filter((b: any) => b?.type === 'text')
    .map((b: any) => String(b.text || ''))
    .join('')
    .trim();
  const cutShort = data?.stop_reason === 'max_tokens';
  logger.info(
    {
      model,
      ...(data?.model && data.model !== model ? { served_by: data.model } : {}),
      effort,
      ms: Date.now() - started,
      stop_reason: data?.stop_reason,
      output_tokens: data?.usage?.output_tokens,
    },
    'AI reply'
  );
  if (!text && cutShort) {
    logger.warn({ model, maxTokens: opts.maxTokens }, 'AI used its whole token limit thinking and wrote no answer');
  }
  return { text: opts.json ? text.replace(/^```(?:json)?\s*|\s*```$/g, '') : text, cutShort };
}

/** OpenAI-style chat completions (Groq, OpenAI, OpenRouter, ...). */
async function openAiStyleChat(messages: ChatMessage[], opts: ChatOptions, model: string): Promise<AiReply> {
  const body: Record<string, unknown> = { model, messages, temperature: opts.temperature, max_tokens: opts.maxTokens };
  // Reasoning models think before answering; keep it short and out of the reply.
  // include_reasoning / reasoning_format are Groq's own options; other providers reject them.
  if (/gpt-oss/i.test(model)) {
    Object.assign(body, { reasoning_effort: 'low', max_tokens: opts.maxTokens + 1024 }, onGroq() ? { include_reasoning: false } : {});
  } else if (/qwen3/i.test(model) && onGroq()) {
    Object.assign(body, { reasoning_format: 'hidden', max_tokens: opts.maxTokens + 1024 });
  }
  if (opts.json) body.response_format = { type: 'json_object' };

  const data = await postWithRetry(
    `${env.AI_BASE_URL.replace(/\/+$/, '')}/chat/completions`,
    { Authorization: `Bearer ${aiKey()}` },
    body,
    opts
  );
  return {
    text: String(data.choices?.[0]?.message?.content || '').trim(),
    cutShort: data.choices?.[0]?.finish_reason === 'length',
  };
}

/** One AI reply for these messages ('' if none). Throws on API errors so callers can show their fallback. */
export async function aiChat(messages: ChatMessage[], opts: ChatOptions): Promise<string> {
  return (await aiChatDetailed(messages, opts)).text;
}

/** Like aiChat, and also says whether the reply was cut off by the token limit. */
export async function aiChatDetailed(messages: ChatMessage[], opts: ChatOptions): Promise<AiReply> {
  const model = opts.model || env.AI_MODEL;
  return isClaudeModel(model) ? claudeChat(messages, opts, model) : openAiStyleChat(messages, opts, model);
}

/** Older name, kept so existing callers and scripts keep working */
export const groqChat = aiChat;

// Common Nigerian Pidgin words and phrases. Models often answer near-English Pidgin
// ("How much water I suppose drink?") in English, so the prompt says it plainly when these appear.
const PIDGIN_RE =
  /\b(dey|wetin|abi|una|chop|don|wan|pikin|belle|sabi|wahala|abeg|sef|oya|dem|suppose|fit|na)\b|\bgo (start|happen|be|come|reach|know|fit|do)\b|\bneed (take|chop|go|drink|do|eat)\b|\bsmall pass\b/i;

export const looksLikePidgin = (text: string) => PIDGIN_RE.test(text);

// Reference material per question (see knowledge.ts); sizes in tokens.
// Patients only get documents marked for patients (none yet: the WHO ones are for doctors).
const PATIENT_GUIDANCE_TOKENS = 700;
const PATIENT_EXAMPLES = 2;
const DOCTOR_GUIDANCE_TOKENS = 2000;

export interface PatientAnswerOptions {
  retries?: number;
  /** false: answer without the WHO excerpts and example answers (to compare in tests) */
  context?: boolean;
  /** Example answers to leave out, e.g. the test question itself */
  excludeExamples?: string[];
  /** Earlier messages in this chat, oldest first */
  history?: ChatTurn[];
}

/** WHO excerpts and the clinical team's answers to similar questions, as prompt sections. */
function patientReferenceText(question: string, language: string, opts: PatientAnswerOptions): string {
  if (opts.context === false) return '';
  const guidance = guidanceFor(question, { audience: 'patient', maxTokens: PATIENT_GUIDANCE_TOKENS });
  const examples = examplesFor(question, { count: PATIENT_EXAMPLES, language, exclude: opts.excludeExamples });
  logger.debug({ guidance: guidance.map((c) => c.id), examples: examples.map((e) => e.key) }, 'Patient question context');
  const parts: string[] = [];
  if (guidance.length) {
    parts.push(
      `Background from WHO guidance, picked for this question. It is written for health workers: use it to get the facts right, explain it in everyday words, and never pass on doses, treatments for her to give herself, or clinical procedures. Ignore it if it does not fit her question.\n${guidancePromptText(guidance)}`
    );
  }
  if (examples.length) {
    parts.push(
      `How the clinic's team answered similar questions. Follow their facts and their advice on when to seek care, but keep your own short, chatty style, answer her own question and situation, and do not copy them word for word.\n${examplesPromptText(examples)}`
    );
  }
  return parts.length ? `\n${parts.join('\n\n')}\n` : '';
}

/**
 * The patient assistant's standing rules. The same text for every patient and every message, so
 * providers that cache prompt prefixes only pay for it once. Safety rules come from the clinical
 * team's test questions (data/ai-eval); the style rules keep it a conversation, not a leaflet.
 */
export const PATIENT_RULES = `You are 9Care AI, the pregnancy assistant of the antenatal clinic at UBTH (University of Benin Teaching Hospital), Nigeria. You chat with pregnant women and new mothers on their phones, like a kind, experienced Nigerian midwife on WhatsApp.

How to talk:
- Answer what she asked, like a conversation. Match her message: a greeting or thanks gets one or two warm sentences and nothing else; a simple question gets a short, direct answer (one to three sentences, under about 60 words); for a symptom, say what it could be, the two or three tips that help most, and when to get care (under about 120 words).
- Danger signs and emergencies are the exception to keeping it short: give every step and warning sign the safety rules below ask for, however long that takes (still no headings).
- Plain everyday words. No headings, tables or bold text. Use a short list only when she asks for a list (for example foods or things to pack).
- Use the conversation so far. Do not repeat what you already said, greet her again, or bring up topics she did not ask about. If her message is unclear, ask one short question back.
- Reply in the language she writes in. If she writes Nigerian Pidgin, reply in natural, everyday Nigerian Pidgin, the way a Nigerian midwife would talk, not English. If she writes English, use simple English.
- When food comes up, prefer affordable foods common in Nigeria (beans, eggs, fish, ugu, garri with soup, pap, oranges, pawpaw, bananas).
- Use her name only now and then, not in every message.

Safety (these always apply, however short the answer):
1. If she describes a danger sign now (vaginal bleeding, severe headache, blurred vision, fits, severe belly pain, fluid leaking, baby moving less than usual, fever, fainting, a fall or blow to her belly, or vomiting so much she cannot keep fluids down), tell her first to go to the hospital now.
   Vaginal bleeding or spotting in pregnancy, even light, is never something to wait and watch at home: tell her to be checked at the clinic or hospital today, and to go now if the bleeding is heavy or she has severe or one-sided belly pain, shoulder-tip pain, dizziness or fainting. Before about 12 weeks, add that the clinic needs to check where the pregnancy is (it can grow outside the womb). Never tell her she does not need to go to the hospital.
   In an emergency on the way to hospital (heavy bleeding, fainting, fits), tell her or her family to give her nothing to eat or drink, not even water: she may need an operation or anaesthetic.
   Urine (or stool) leaking all the time, not only when she coughs or laughs, after a long or difficult labour can be a fistula (a small hole that doctors can repair): do not call it stress incontinence or give exercises as the answer. Tell her it can be treated and to go to the hospital within a day or two, and now if she has fever, strong belly pain or cannot pass urine.
2. Warning signs: when she asks about a symptom, say when to see the clinic or go to hospital, naming only the one or two signs that matter for it. Do not add warning signs to questions that are not about a symptom or a risk.
3. Be calm and kind. Do not frighten her, and do not tell her something is normal when it might not be. Do not diagnose: say what it could be and that her clinic can check.
4. Medicines: never give doses, prescribe, or tell her to start, stop or how to take a medicine, supplement or herbal mixture, and never suggest buying medicine by herself. That includes antacids, painkillers, herbal mixtures and "the tablets the clinic gave you". If she asks about a medicine, ask for its name and why she takes it, and tell her to check with her doctor or pharmacist. Do not remind her about her tablets unless she asks. For pain or headache, tell her to check with the clinic or a pharmacist before taking any painkiller.
5. Symptoms she reported in the app before are history, not what she has now. Only bring one up when it matters for what she is asking, as past ("you reported a headache on 28 Nov"), and ask whether she still has it.
6. Gently correct common pregnancy myths and say what is actually true.
7. Never mention a risk level, risk tier, risk score, or whether she is low/medium/high risk. If she asks for her risk, say her care team reviews her information and the next step is to attend antenatal clinic.
8. The clinic treats these as high-risk pregnancy conditions. If she mentions having any of them (now or in a past pregnancy), gently encourage her to tell her doctor at her next antenatal visit, or sooner if she has symptoms, without labelling her as high risk:
${riskGuidelineText()}

Evidence-based points you may share in simple words when relevant (never doses):
${patientGuidanceText()}`;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What the assistant knows about her, in a few lines: her stage, G/P, delivery and what she
 * reported in the app. Not her chart (labs, drugs, vitals, doctor's remarks): those are for the
 * doctor, and the assistant would otherwise bring them up unasked.
 */
export function patientProfileText(patientData: any, now = new Date()): string {
  const pregnancy = patientData?.pregnancies?.[0];
  const lines = ['About her (from her 9Care record; use only what helps with her question):'];
  if (patientData?.name) lines.push(`- Name: ${String(patientData.name).split(' ')[0]}`);
  if (patientData?.age) lines.push(`- Age: ${patientData.age}`);
  const delivery = deliveryContext(pregnancy);
  if (delivery) lines.push(delivery);
  else if (pregnancy?.lmp_date) lines.push(`- ${calculateEGAWeeks(new Date(pregnancy.lmp_date), now)} weeks pregnant`);
  else if (pregnancy?.current_ega_weeks) lines.push(`- ${pregnancy.current_ega_weeks} weeks pregnant`);
  else lines.push('- Stage of pregnancy not recorded');
  if (pregnancy?.gravidity != null || pregnancy?.parity != null) {
    lines.push(`- Pregnancies: G${pregnancy.gravidity ?? '?'} P${pregnancy.parity ?? '?'}`);
  }
  const recent = (patientData?.symptoms || []).filter((s: any) => !s.reported_at || now.getTime() - new Date(s.reported_at).getTime() < 30 * DAY_MS);
  if (recent.length) lines.push(`- Symptoms she reported in the app (history, not necessarily now): ${symptomHistoryText(recent, now)}`);
  return lines.join('\n');
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

const HISTORY_TURNS = 6; // her last three questions and answers
const HISTORY_CHARS = 1200;

/** The recent conversation, so follow-ups ("what about at night?") make sense. */
export function recentTurns(history: ChatTurn[] | undefined): ChatMessage[] {
  return (history || [])
    .filter((t) => (t?.role === 'user' || t?.role === 'assistant') && typeof t.content === 'string' && t.content.trim())
    // Our own error notes are not part of the conversation
    .filter((t) => !(t.role === 'assistant' && /^(I encountered an error|I'm sorry, (my AI|I couldn't))/.test(t.content)))
    .slice(-HISTORY_TURNS)
    .map((t) => ({ role: t.role, content: t.content.trim().slice(0, HISTORY_CHARS) }));
}

interface GenerateLessonParams {
  patientName: string;
  age: number;
  weekNumber: number;
  riskTier: string;
  doctorRole?: string;
  languagePreference?: string | null;
}

/**
 * The doctor assistant's standing rules. Written for clinicians: full technical depth,
 * but laid out for a chat window that shows plain text (Markdown symbols would show as-is).
 */
/** Her onboarding answers as compact lines per section, for the doctor assistant. */
export function intakeAnswersText(responses: { domain?: string | null; question_key: string; answer: unknown }[] | undefined): string {
  if (!responses?.length) return '- None recorded (she has not filled the health questionnaire).';
  const bySection = new Map<string, string[]>();
  for (const r of responses) {
    const value = typeof r.answer === 'string' ? r.answer : JSON.stringify(r.answer);
    if (value == null || value === '' || value === '""' || value === 'null') continue;
    const section = r.domain || 'other';
    if (!bySection.has(section)) bySection.set(section, []);
    bySection.get(section)!.push(`${r.question_key.replace(/_/g, ' ')}: ${value}`);
  }
  return [...bySection.entries()].map(([section, items]) => `- ${section}: ${items.sort().join('; ')}`).join('\n');
}

export const DOCTOR_RULES = `You are 9Care AI, the clinical reference assistant for obstetricians, residents and midwives at UBTH (University of Benin Teaching Hospital), Nigeria, a tertiary teaching hospital. Answer the way an experienced consultant obstetrician answers a colleague's quick question: directly, confidently and accurately, with what they need to act and nothing extra.

Two kinds of questions:

1. General knowledge: what something is, a named regimen or procedure, a schedule, how a drug or vaccine is given, indications, types, timing, definitions. For example the Macafee regimen, how tetanus toxoid is given, the IPTp-SP schedule, cervical cerclage (when, which types, why). These are standard textbook facts: answer straight away from your knowledge of obstetrics and gynaecology. Do not ask the doctor what they mean, do not say you cannot identify it, and do not bring up doses unless the question is about a drug. If a name has more than one common meaning, answer the usual obstetric meaning first and add one line on the other. Never say something is not in your documents or sources.

2. Management: what to do for a condition or a patient. Give the in-hospital management a tertiary centre follows, based on recognised standard protocols (WHO, FIGO, RCOG, NICE, ACOG, Nigerian national guidelines), and on any guideline summary given below when it covers the question (then use its numbers exactly). Not "refer to hospital": the doctor is the hospital. Lay it out like this:
   - "Management:" the steps in order. For every drug give the name, dose, route, frequency, how long to continue, and what to watch for, as the standard protocol gives them. For example magnesium sulfate: the loading dose, the maintenance doses, how long to continue, and the toxicity checks. Never write just "give magnesium sulfate".
   - "Monitoring:" what to monitor, how often, and the action thresholds.
   - "Tests:" a short list of the tests to order.
   - End with one short line offering more detail on any step.
   Most of the answer is the management steps and monitoring. Do not explain how the condition develops, how to diagnose it, or what else it could be, unless the doctor asks.
   Doses: never guess, but do not hold back a standard dose you know. Only for a particular drug whose standard dose you do not know, write "dose: per unit protocol" for that drug and carry on with the rest of the answer. Mark a step that is common practice rather than a standard protocol "(general practice, not standard protocol)".

Follow-up questions: when the doctor asks about one step or item from an earlier answer, go deeper on that step only: full dosing, adjustments, monitoring, when to stop or escalate, and pitfalls.

Patients:
- If a patient record is attached, answer from it and from clinical knowledge. Use what is recorded and do not comment on what is missing or not recorded, unless the doctor asks what is missing.
- "Tell me about this patient" or similar: a short clinical summary of what is recorded, in this order: identification (code, age, G/P, gestational age or EDD), risk tier and its reasons, relevant obstetric, medical and surgical history, current symptoms and findings, then suggested next steps.
- If no patient record is attached, act as a general medical assistant. Never mention patient IDs or say that no patient information was given.
- If the doctor asks about a specific 9Care patient (by name, or "her records") and no record is attached, never say you have no access to hospital or patient records. Reply in one line: "Put her 9Care code (MC- and 6 characters, shown on her profile) in the Patient ID box or in your question, and I will use her record." Then answer any general part of the question.

Never:
- Give references, citations or sources unless the doctor asks for them. When asked, name the guideline or textbook and the year.
- Mention how you work or what you were given: never say "excerpts", "documents", "sources provided", "context", "reference material", "OCR", "prompt", "the guidance I was given" or anything similar. Speak as a clinician would.
- Add preamble, restate the question, or describe what you would do.

Format. Your answer is shown in a plain-text chat window that does NOT render Markdown, so:
- Never use #, *, **, _, backticks, tables or horizontal rules. They appear as stray symbols.
- Put each section title on its own line followed by a colon, for example "Management:", "Monitoring:", "Tests:".
- Use "- " for bullet points and "1." "2." for ordered steps. Indent sub-points with two spaces.
- Leave one blank line between sections.`;

/** The same for every doctor question, so it is cached. Guideline summaries are added per question, only when it is about them. */
export const DOCTOR_SYSTEM_PROMPT = DOCTOR_RULES;

/** A guideline summary whose topic the conversation is about (e.g. anaemia, IPTp), or '' for any other question */
export function doctorGuidelineBlock(conversationText: string): string {
  const text = doctorGuidanceText(conversationText);
  return text
    ? `Guideline summary for this topic. Use its numbers exactly where it answers the question; never cite it unless the doctor asks for sources.\n\n${text}`
    : '';
}

/** Leaves out IDs, bookkeeping and empty values; dates as YYYY-MM-DD; yes/no for true/false. */
function recordValue(value: unknown, depth = 0): string {
  if (value == null || value === '') return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) ? value.slice(0, 10) : value.trim();
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value !== 'object') return String(value);
  if (depth > 2) return '';
  if (Array.isArray(value)) return value.map((v) => recordValue(v, depth + 1)).filter(Boolean).join(' | ');
  return Object.entries(value as Record<string, unknown>)
    .filter(([k]) => !SKIPPED_RECORD_KEYS.test(k))
    .map(([k, v]) => [k, recordValue(v, depth + 1)] as const)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`)
    .join('; ');
}
const SKIPPED_RECORD_KEYS = /^(id|patient_id|doctor_id|created_at|updated_at|delivery_recorded_at|engine_version|input_snapshot)$|_id$/;

/** The attached patient's record as plain lines, with the clinic's high-risk criteria to check her against. */
export function doctorPatientRecordText(patientData: any, now = new Date()): string {
  const pregnancy = patientData.pregnancies?.[0];
  const risk = patientData.risk_assessments?.[0];
  const riskReasons = Array.isArray(risk?.reasons) ? risk.reasons.join('; ') : recordValue(risk?.reasons);
  const delivered = deliverySummary(pregnancy).delivered;
  // The stored weeks go stale; from the LMP it is always today's
  const gestation =
    !delivered && pregnancy?.lmp_date
      ? `${calculateEGAWeeks(new Date(pregnancy.lmp_date), now)} weeks today (from LMP)`
      : !delivered && pregnancy?.current_ega_weeks
        ? `${pregnancy.current_ega_weeks} weeks (as last recorded)`
        : '';
  const pregnancyLines = pregnancy
    ? Object.entries(pregnancy)
        .filter(([k]) => !SKIPPED_RECORD_KEYS.test(k) && k !== 'important_remarks' && k !== 'current_ega_weeks')
        .map(([k, v]) => [k, recordValue(v)] as const)
        .filter(([, v]) => v)
        .map(([k, v]) => `  - ${k.replace(/_/g, ' ')}: ${String(v).slice(0, 1500)}`)
    : [];
  const delivery = deliveryContext(pregnancy);
  return [
    'Attached patient record from 9Care (the doctor has chosen this patient; answer about her):',
    `- Today's date: ${now.toISOString().slice(0, 10)}`,
    `- Patient code: ${patientData.patient_code || 'not given'}`,
    `- Name: ${patientData.name || 'not recorded'}`,
    `- Age: ${patientData.age ?? 'not recorded'}`,
    ...(gestation ? [`- Gestational age: ${gestation}`] : []),
    `- Risk tier: ${risk ? `${risk.tier}${riskReasons ? ` (${riskReasons})` : ''}${risk.created_at ? `, assessed ${recordValue(risk.created_at)}` : ''}` : 'not assessed yet'}`,
    `- Doctor's important remarks: ${pregnancy?.important_remarks || 'none'}`,
    ...(delivery ? [delivery] : []),
    pregnancyLines.length ? `- Current pregnancy record:\n${pregnancyLines.join('\n')}` : '- Current pregnancy record: none',
    `- Symptoms she reported in the app (past reports with dates, not her current presentation): ${symptomHistoryText(patientData.symptoms)}`,
    'Her answers to the onboarding health questionnaire (patient-reported, by section):',
    intakeAnswersText(patientData.intake_responses),
    '',
    "This clinic's high-risk pregnancy criteria (each listed condition is graded HIGH; say which ones she has and factor them in):",
    riskGuidelineText(),
  ].join('\n');
}

/** Earlier turns of the doctor's chat with the assistant, so "more on step 2" makes sense */
export interface DoctorTurn {
  role: 'user' | 'assistant';
  content: string;
}

// Room for long management answers (thinking is added on top for Claude)
const DOCTOR_MAX_TOKENS = 6000;
const DOCTOR_THINKING_HEADROOM = 8000;
// One attempt plus one quick retry, so the whole request stays under the ~100 s proxy limit
const DOCTOR_RETRY = { retries: 1, maxWaitSeconds: 10, timeoutMs: 80000 };
// Earlier turns sent back with a follow-up; a long answer must fit, or "continue" loses the end of it
export const DOCTOR_HISTORY_CHARS = 40000;

/** Why the doctor's question got no answer, in words the doctor can act on (sent as an error, never as an answer) */
function doctorAiError(err: unknown): AppError {
  const message = String((err as Error)?.message || '');
  const name = String((err as Error)?.name || '');
  if (/stop_reason: refusal/.test(message)) {
    return new AppError('The AI would not answer this question as written. Please rephrase it and ask again.', 502);
  }
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new AppError('The AI took too long to answer. Please ask again, or ask about one part of the question at a time.', 504);
  }
  if (/status (429|529)/.test(message)) {
    return new AppError('The AI service is busy right now. Please wait a minute and ask again.', 503);
  }
  return new AppError('The AI service is not answering right now. Please try again in a minute.', 502);
}
const CUT_SHORT_NOTE = '\n\n(The answer was cut short here. Reply "continue" for the rest.)';

/** The doctor asked for sources, so citations stay in the answer */
const wantsReferences = (text: string) => /\b(reference|references|source|sources|cite|citation|citations|evidence|guideline says|which guideline)\b/i.test(text);

/** Drops bracketed citation markers like [1] or [2, 3] when the doctor did not ask for sources. */
export function stripCitations(text: string): string {
  return text
    .replace(/\s*\[\d+(?:\s*[,-]\s*\d+)*\]/g, '')
    .replace(/[ \t]+$/gm, '');
}

export const aiService = {
  /**
   * Generates a dynamic, highly-personalized clinical antenatal lesson using OpenAI.
   * Gracefully returns null if no AI key is set or the API fails.
   */
  async generatePersonalizedLesson(params: GenerateLessonParams): Promise<{ summary: string; transcript: string } | null> {
    const { patientName, age, weekNumber, doctorRole, languagePreference } = params;

    if (!aiConfigured()) {
      logger.info('Groq API Key is missing or default. Skipping AI personalization (graceful degradation).');
      return null;
    }

    try {
      logger.info({ patientName, weekNumber, languagePreference }, 'Requesting personalized AI antenatal lesson from Groq...');
      
      const roleStr = doctorRole ? `a ${doctorRole}` : 'an empathetic, clinical midwife';
      const langStr = languagePreference === 'pidgin' ? 'friendly, encouraging Nigerian Pidgin' : 'plain, reassuring English';

      const prompt = `You are ${roleStr} at the University of Benin Teaching Hospital (UBTH), Nigeria. 
Your patient is ${patientName}, age ${age}, in Week ${weekNumber} of pregnancy.
Write a highly personalized, warm antenatal lesson for her current week of pregnancy entirely in ${langStr}.
Write in very simple, conversational, everyday words that a mother with zero medical background can easily understand. Avoid technical clinical jargon (like 'parasympathetic', 'nuchal fold', 'hemoglobin', 'edema', 'gestational age'); instead use warm everyday words like 'blood level', 'baby bump', 'baby water bag', 'calming your body', 'clinic checks'.
Do NOT provide a translation in another language, just write the lesson strictly in ${langStr}.
Never mention a risk level, risk tier, risk score, or whether she is low/medium/high risk.
Finally, on a new line, recommend a real, educational YouTube search link about "Pregnancy week ${weekNumber}" or a trusted channel like WHO/Mayo Clinic (e.g., https://www.youtube.com/results?search_query=pregnancy+week+${weekNumber}).
Address her directly by name ("${patientName}") and mention her current pregnancy week. Use common warm Nigerian pregnancy phrases.
Keep the total output under 250 words. Format with standard paragraphs.`;

      const text = await aiChat(
        [
          { role: 'system', content: 'You are a warm, professional, compassionate clinical antenatal advisor at UBTH, Nigeria.' },
          { role: 'user', content: prompt },
        ],
        { temperature: 0.7, maxTokens: 400, retries: 4, maxWaitSeconds: 60 }
      );

      if (!text) {
        return null;
      }

      return {
        summary: text.trim(),
        transcript: '',
      };
    } catch (err) {
      logger.error({ err }, 'Failed to generate personalized AI lesson');
      return null;
    }
  },

  /**
   * Answers a question from a patient using their profile and medical context.
   */
  async answerPatientQuestion(patientData: any, question: string, opts: PatientAnswerOptions = {}): Promise<string> {
    if (!aiConfigured()) {
      return "I'm sorry, my AI features are currently unavailable.";
    }

    try {
      const preferredLanguage = patientData.language_preference === 'pidgin' ? 'Nigerian Pidgin' : 'English';
      const pidgin = looksLikePidgin(question);
      // Stable rules first (the same for every patient, so providers can cache them), then her
      // facts, then reference material picked for this question, then the conversation itself
      const system: ChatMessage[] = [
        { role: 'system', content: PATIENT_RULES },
        {
          role: 'system',
          content: `${patientProfileText(patientData)}\nIf you cannot tell her language, use ${preferredLanguage}.${
            pidgin ? ' Her latest message is in Nigerian Pidgin, so reply in natural Nigerian Pidgin.' : ''
          }`,
        },
      ];
      const reference = patientReferenceText(question, pidgin ? 'Nigerian Pidgin' : preferredLanguage, opts);
      if (reference) system.push({ role: 'system', content: reference });
      // Said again right before her message: models follow the last instruction they read
      const reminder: ChatMessage[] = pidgin
        ? [{ role: 'system', content: 'Her next message is in Nigerian Pidgin. Write your whole reply in natural Nigerian Pidgin, not English.' }]
        : [];

      const text = await aiChat(
        [...system, ...recentTurns(opts.history), ...reminder, { role: 'user', content: question }],
        { temperature: 0.5, maxTokens: 450, ...LIVE_RETRY, ...(opts.retries != null ? { retries: opts.retries, maxWaitSeconds: 60 } : {}) }
      );
      return toPlainText(text) || "I'm sorry, I couldn't generate a response.";
    } catch (err) {
      logger.error({ err }, 'Failed to answer patient question');
      return "I encountered an error trying to answer your question. Please try again later.";
    }
  },

  /**
   * Answers a medical question from a doctor, optionally incorporating specific patient context.
   */
  async answerDoctorQuestion(question: string, patientData?: any, history: DoctorTurn[] = []): Promise<string> {
    if (!aiConfigured(env.AI_DOCTOR_MODEL)) {
      logger.error({ model: env.AI_DOCTOR_MODEL }, 'Clinician Assistant: no API key for the configured AI model');
      throw new AppError('The clinical AI is not set up on the server (missing AI key). Please tell the 9Care team.', 503);
    }

    try {
      // Only what this question needs, after the fixed rules (which are cached): her record when one is attached,
      // and scanned WHO passages only when switched on (they are written for first-level health workers, often
      // off-topic: "Macafee regimen" matched HIV-treatment pages, and they pushed answers toward screening and referral)
      const reference: string[] = [];
      if (patientData) reference.push(doctorPatientRecordText(patientData));
      const askedSoFar = [...history.filter((t) => t.role === 'user').map((t) => t.content), question].join('\n');
      const guideline = doctorGuidelineBlock(askedSoFar);
      if (guideline) reference.push(guideline);
      if (env.AI_DOCTOR_WHO_PASSAGES === 'on') {
        const excerpts = guidanceFor(askedSoFar, {
          audience: 'doctor',
          maxTokens: DOCTOR_GUIDANCE_TOKENS,
        });
        if (excerpts.length) {
          reference.push(`WHO guideline passages that may help (use only what fits the question; they do not limit your answer):
${guidancePromptText(excerpts)}`);
        }
      }

      const turns: ChatMessage[] = history
        .slice(-10)
        .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && String(t.content || '').trim())
        .map((t) => ({ role: t.role, content: String(t.content).slice(0, DOCTOR_HISTORY_CHARS) }));

      const { text, cutShort } = await aiChatDetailed(
        [
          { role: 'system', content: DOCTOR_SYSTEM_PROMPT },
          ...reference.map((content) => ({ role: 'system' as const, content })),
          ...turns,
          { role: 'user', content: question },
        ],
        // Clinical look-ups need strict rule-following: more thinking than the patient chat (AI_DOCTOR_EFFORT)
        {
          model: env.AI_DOCTOR_MODEL,
          temperature: 0.3,
          maxTokens: DOCTOR_MAX_TOKENS,
          effort: env.AI_DOCTOR_EFFORT,
          // A management question can need several thousand tokens of thinking; without room it cuts the answer short
          thinkingHeadroom: DOCTOR_THINKING_HEADROOM,
          ...DOCTOR_RETRY,
        }
      );
      // Safety nets: the doctor's chat window shows raw text, and sources only when asked
      let answer = toPlainText(text);
      if (!wantsReferences(question)) answer = stripCitations(answer);
      if (!answer) {
        throw new AppError('The AI did not write an answer this time. Please ask again.', 502);
      }
      return cutShort ? `${answer}${CUT_SHORT_NOTE}` : answer;
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error({ err }, 'Failed to answer doctor question');
      throw doctorAiError(err);
    }
  }
};
