/**
 * Pre-consult Summary Generator
 *
 * Template-based, NOT AI at runtime. Produces a one-paragraph summary
 * for doctors to review before a patient consultation.
 *
 * Format:
 * "IMPORTANT: {doctor's important remarks}. Mrs. {name}, age {age}, G{g}P{p} ({a}A), currently {ega} weeks.
 *  History: {previous C-sections, miscarriages, ...}. Previously reported symptoms: {symptom, date}.
 *  {chronic}. Risk: {tier}. Last BP: {bp}."
 */

export interface SummaryInput {
  name: string;
  age: number | null;
  gravidity: number | null;
  parity: number | null;
  /** Number of children currently alive — shown as G2P1 (1A) */
  children_alive: number | null;
  ega_weeks: number | null;
  /** Symptoms she reported (with dates when known): shown as past reports */
  recent_symptoms: (string | { symptom_key: string; severity?: string | null; reported_at?: Date | string | null })[];
  /** Doctor's standing remarks for this pregnancy: shown first */
  important_remarks?: string | null;
  /** e.g. "Previous C-section x2", "1 miscarriage" */
  obstetric_history?: string[];
  chronic_conditions: string[];
  risk_tier: string | null;
  bp_systolic: number | null;
  bp_diastolic: number | null;
}

/** Turn symptom_key / raw labels into readable clinical text */
export function humanizeSymptom(raw: string): string {
  if (!raw) return '';
  const key = String(raw).trim();
  const map: Record<string, string> = {
    severe_headache: 'severe headache',
    headache: 'headache',
    blurred_vision: 'blurred vision',
    visual_disturbance: 'visual disturbance',
    swelling: 'swelling',
    swollen_hands_face: 'swollen hands/face',
    epigastric_pain: 'epigastric pain',
    reduced_fetal_movement: 'reduced fetal movement',
    vaginal_bleeding: 'vaginal bleeding',
    severe_vomiting: 'severe vomiting',
    liquor_drainage: 'liquor drainage',
    convulsions: 'convulsions',
    chest_pain: 'chest pain',
    difficulty_breathing: 'difficulty breathing',
    fever: 'fever',
  };
  const slug = key.toLowerCase().replace(/\s+/g, '_');
  if (map[slug]) return map[slug];
  return key.replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

type ReportedSymptom = string | { symptom_key: string; severity?: string | null; reported_at?: Date | string | null };

const shortDate = (d: Date | string) =>
  new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' });

/**
 * Symptoms she reported in the app, as past reports with their dates
 * ("severe headache (severe), reported 28 Nov 2026, 2 days ago"). She may no longer have them.
 */
export function symptomHistoryText(symptoms: ReportedSymptom[] | null | undefined, now: Date = new Date()): string {
  if (!symptoms || !symptoms.length) return 'None reported';
  const seen = new Set<string>();
  const items: string[] = [];
  for (const s of symptoms) {
    const key = typeof s === 'string' ? s : s.symptom_key;
    const name = humanizeSymptom(key);
    if (!name) continue;
    if (typeof s === 'string' || !s.reported_at) {
      if (seen.has(name)) continue;
      seen.add(name);
      items.push(name);
      continue;
    }
    const when = new Date(s.reported_at);
    const days = Math.max(0, Math.floor((now.getTime() - when.getTime()) / 86400000));
    const ago = days === 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`;
    items.push(`${name}${s.severity ? ` (${s.severity})` : ''}, reported ${shortDate(when)}, ${ago}`);
  }
  return items.length ? items.join('; ') : 'None reported';
}

export function generatePreConsultSummary(input: SummaryInput): string {
  const title = 'Mrs.';
  const name = input.name || 'Unknown';
  const age = input.age != null ? `age ${input.age}` : 'age unknown';
  let gp = 'G?P?';
  if (input.gravidity != null && input.parity != null) {
    gp = `G${input.gravidity}P${input.parity}`;
  } else if (input.gravidity != null) {
    gp = `G${input.gravidity}P?`;
  } else if (input.parity != null) {
    gp = `G?P${input.parity}`;
  }
  // Children alive: G2P1 (1A)
  if (input.children_alive != null && !Number.isNaN(Number(input.children_alive))) {
    gp += ` (${Number(input.children_alive)}A)`;
  }
  const ega = input.ega_weeks != null ? `${input.ega_weeks} weeks` : 'EGA unknown';

  // Past reports with dates, not "presenting with": a headache from last week may be gone
  const symptoms = symptomHistoryText(input.recent_symptoms);

  const chronic =
    input.chronic_conditions.length > 0
      ? input.chronic_conditions.join('. ')
      : 'No chronic illness';
  const tier = input.risk_tier || 'Not assessed';
  const bp =
    input.bp_systolic != null && input.bp_diastolic != null
      ? `${input.bp_systolic}/${input.bp_diastolic}`
      : 'N/A';

  const important = input.important_remarks?.trim() ? `IMPORTANT: ${input.important_remarks.trim()}. ` : '';
  const history = input.obstetric_history?.length ? ` History: ${input.obstetric_history.join('; ')}.` : '';
  return `${important}${title} ${name}, ${age}, ${gp}, currently ${ega}.${history} Previously reported symptoms: ${symptoms}. ${chronic}. Risk: ${tier}. Last BP: ${bp}.`;
}
