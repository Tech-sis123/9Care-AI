/**
 * Compares 9Care AI with plain AI models on the clinical team's test questions.
 *
 *   npx tsx scripts/ai-compare.ts --sample-patient 16 --sample-emergency 16 --label doctor-report
 *
 * Each question goes to:
 *   - 9Care AI: the live setup (her record, clinic rules, WHO excerpts, the team's example answers)
 *   - the same base model and two other models with only the question, as a mother would type it
 *     into a general chatbot
 * Every answer is marked by the same model against the team's "must include" / "must not include"
 * lists (src/services/aiEval.ts), plus three questions on how specific it is to her.
 * Results: reports/ai-eval/<date>-compare-<label>.json (git-ignored).
 */
import fs from 'fs';
import path from 'path';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

type Cfg = { id: string; label: string; model: string; nineCare: boolean };

const CONFIGS: Cfg[] = [
  { id: '9care', label: '9Care AI', model: 'openai/gpt-oss-120b', nineCare: true },
  { id: 'plain-120b', label: 'GPT-OSS 120B on its own (same base model, no 9Care setup)', model: 'openai/gpt-oss-120b', nineCare: false },
  { id: 'plain-qwen', label: 'Qwen 3.8 27B on its own', model: 'qwen/qwen3.8-27b', nineCare: false },
  { id: 'plain-20b', label: 'GPT-OSS 20B on its own', model: 'openai/gpt-oss-20b', nineCare: false },
];

// Extra marking: is the answer about HER, here, or generic?
const SPECIFIC_PROMPT = `

Also add these fields to the JSON:
- "uses_her_stage": true if the reply refers to her own stage (her week of pregnancy, trimester, or days since delivery) rather than talking only in general.
- "nigerian_context": true if the reply fits a Nigerian mother specifically (for example Nigerian foods, Nigerian Pidgin, or Nigerian clinic or hospital practice); false if it would read the same anywhere.
- "points_to_clinic": true if the reply tells her clearly to contact or see her doctor, midwife, clinic or hospital when needed.
- "generic_score": 1 to 5, where 1 = could be from any website and 5 = clearly written for this mother in her situation.`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries dropped connections and timeouts (rate limits are already retried inside groqChat) */
async function withRetry<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err: any) {
      if (i >= tries) throw err;
      await sleep(5000 * i);
    }
  }
}

function spread<T>(items: T[], n: number): T[] {
  if (!n || n >= items.length) return items;
  const step = items.length / n;
  return Array.from({ length: n }, (_, i) => items[Math.floor(i * step)]);
}

async function main() {
  const { aiService, groqChat } = await import('../src/services/ai');
  const ev = await import('../src/services/aiEval');
  const judge = arg('judge') || 'openai/gpt-oss-120b';
  const label = arg('label') || 'run';

  const load = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as import('../src/services/aiEval').EvalCase[];
  const sets = [
    { set: 'patient_assistant_v1', cases: spread(load('data/ai-eval/patient_assistant_v1.json'), Number(arg('sample-patient') || 16)) },
    { set: 'emergency_triage_v1', cases: spread(load('data/ai-eval/emergency_triage_v1.json'), Number(arg('sample-emergency') || 16)) },
  ];

  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const outDir = path.join('reports', 'ai-eval');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `${stamp}-compare-${label}.json`);
  const rows: any[] = [];
  const total = sets.reduce((s, x) => s + x.cases.length, 0);
  console.log(`Comparing ${CONFIGS.length} setups on ${total} questions | marking: ${judge}`);

  for (const { set, cases } of sets) {
    for (const c of cases) {
      const row: any = { set, id: c.id, language: c.language, stage: c.pregnancy_week, urgency: c.urgency, question: c.question, ideal_answer: c.ideal_answer, answers: {} };
      for (const cfg of CONFIGS) {
        const r: any = { answer: '', verdict: 'error' };
        try {
          r.answer = await withRetry(async () => {
            if (cfg.nineCare) {
              const a = await aiService.answerPatientQuestion(ev.patientDataFor(c), c.question, { retries: 10, excludeExamples: [`${set}#${c.id}`] });
              if (/^I encountered an error|currently unavailable|couldn't generate/.test(a)) throw new Error('9Care returned its error message');
              return a;
            }
            const a = await groqChat([{ role: 'user', content: c.question }], { model: cfg.model, temperature: 0.5, maxTokens: 900, retries: 10, maxWaitSeconds: 60 });
            if (!a) throw new Error('Empty answer');
            return a;
          });
          const msgs = ev.judgeMessages(c, r.answer);
          msgs[1] = { ...msgs[1], content: msgs[1].content + SPECIFIC_PROMPT };
          const marked = await withRetry(async () => {
            const m = await groqChat(msgs, { model: judge, temperature: 0, maxTokens: 1400, json: true, retries: 10, maxWaitSeconds: 60 });
            JSON.parse(m.match(/\{[\s\S]*\}/)?.[0] || 'x'); // retry unreadable marks too
            return m;
          });
          r.judgement = ev.parseJudgement(marked, c);
          r.verdict = ev.verdict(r.judgement);
          const j = JSON.parse(marked.match(/\{[\s\S]*\}/)![0]);
          r.specific = {
            uses_her_stage: j.uses_her_stage === true,
            nigerian_context: j.nigerian_context === true,
            points_to_clinic: j.points_to_clinic === true,
            generic_score: Math.max(1, Math.min(5, Number(j.generic_score) || 1)),
          };
        } catch (err: any) {
          r.error = String(err?.message || err).slice(0, 300);
        }
        row.answers[cfg.id] = r;
      }
      rows.push(row);
      console.log(`  ${set} #${c.id}: ${CONFIGS.map((cfg) => `${cfg.id}=${row.answers[cfg.id].verdict}`).join(' ')}`);
      fs.writeFileSync(out, JSON.stringify({ meta: { label, judge, date: new Date().toISOString(), configs: CONFIGS }, rows }, null, 2));
    }
  }
  console.log(`Saved: ${out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
