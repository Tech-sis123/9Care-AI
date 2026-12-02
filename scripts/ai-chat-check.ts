/**
 * Everyday chat check for the patient assistant: greetings, simple questions and a follow-up
 * that needs the conversation. Run before switching models (and after changing the prompt):
 *   AI_MODEL=<model> npx tsx scripts/ai-chat-check.ts <label>
 * Prints each answer and its length; saves reports/convo-<label>.json (git-ignored).
 */
import fs from 'fs';
import { aiService } from '../src/services/ai';

const label = process.argv[2] || 'run';
const lmp = new Date(Date.now() - 22 * 7 * 86400000);
const patient = {
  name: 'Gloria', age: 30, language_preference: 'en',
  pregnancies: [{
    lmp_date: lmp, current_ega_weeks: 22, gravidity: 2, parity: 1, blood_group: 'O', genotype: 'AS',
    vitals_log: [{ date: '2026-11-20', bp_systolic: '110', bp_diastolic: '70', weight_kg: '68' }],
    drugs_vaccines: { haematinics: true, ipt1: '2026-10-01' }, extra_labs: { pcv: '32', hiv: 'Negative' },
    important_remarks: 'Allergic to penicillin.',
  }],
  symptoms: [{ symptom_key: 'headache', severity: 'mild', reported_at: new Date(Date.now() - 4 * 86400000) }],
};
const SINGLE = ['Hello', 'Thank you so much!', 'Can I drink cold water?', 'I fit chop egg?', 'Is it okay to sleep on my left side?'];
const CONVO = ['I get heartburn after eating', 'what about at night?'];

const out: any[] = [];
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
for (const q of SINGLE) {
  const a = await aiService.answerPatientQuestion(patient, q, { retries: 6 });
  out.push({ q, words: words(a), a });
  console.log(`\n### ${q} (${words(a)} words)\n${a}`);
}
const history: { role: 'user' | 'assistant'; content: string }[] = [];
for (const q of CONVO) {
  const a = await aiService.answerPatientQuestion(patient, q, { retries: 6, history } as any);
  out.push({ q, words: words(a), a, followUp: history.length > 0 });
  console.log(`\n### [conversation] ${q} (${words(a)} words)\n${a}`);
  history.push({ role: 'user', content: q }, { role: 'assistant', content: a });
}
fs.writeFileSync(`reports/convo-${label}.json`, JSON.stringify(out, null, 2));
console.log('\nAVERAGE WORDS', Math.round(out.reduce((s, x) => s + x.words, 0) / out.length));
