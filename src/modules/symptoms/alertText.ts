import { humanizeSymptom } from '../../services/summary-generator';
import type { RiskInput } from '../../utils/types';

const plain = (key: string) => humanizeSymptom(key) || key.replace(/_/g, ' ');

const list = (items: string[]) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/**
 * What the patient gets: what she reported, in her own terms, and what to do.
 * No clinical terms (no "pre-eclampsia", "abruption" etc.).
 */
export function patientAlertText(symptomKeys: string[]): string {
  const reported = [...new Set(symptomKeys.map(plain))];
  const what = reported.length ? `You reported ${list(reported)}. ` : '';
  return `9Care AI: ${what}This needs urgent care. Please go to the nearest hospital now. Your doctor has been told.`;
}

/** Her relevant history for the doctor, from her health profile. */
export function historyLines(input: RiskInput): string[] {
  const lines: string[] = [];
  if (input.medical_conditions.length) lines.push(`Conditions: ${input.medical_conditions.join(', ')}`);
  if (input.previous_hypertension_in_pregnancy) lines.push('Previous hypertension in pregnancy');
  if (input.previous_eclampsia) lines.push('Previous pre-eclampsia/eclampsia');
  if (input.previous_csection) lines.push(`Previous C-section x${input.previous_cs_count ?? 1}`);
  if (input.previous_stillbirth) lines.push('Previous stillbirth');
  if (input.previous_pph) lines.push('Previous PPH');
  if (input.miscarriage_count) lines.push(`Miscarriages: ${input.miscarriage_count}`);
  if (input.is_twin_pregnancy) lines.push('Twin pregnancy');
  return lines;
}

/** What the doctor gets: who, how far along, what she reported, the danger signs and her history. */
export function doctorAlertText(params: {
  name: string | null;
  phone: string;
  age: number | null;
  egaWeeks: number | null;
  symptoms: { symptom_key: string; severity: string }[];
  triggers: string[];
  input: RiskInput;
  riskTier: string | null;
}): string {
  const who = [params.name || 'A patient', params.age != null ? `${params.age}y` : null, params.egaWeeks != null ? `${params.egaWeeks} wks` : null]
    .filter(Boolean)
    .join(', ');
  const gp = params.input.gravidity != null || params.input.parity != null ? ` G${params.input.gravidity ?? '?'}P${params.input.parity ?? '?'}` : '';
  const reported = params.symptoms.map((s) => `${plain(s.symptom_key)} (${s.severity})`).join('; ');
  const history = historyLines(params.input);
  const parts = [
    `9Care ALERT: ${who}${gp}.`,
    `Reported: ${reported}.`,
    params.triggers.length ? `Danger signs: ${params.triggers.join('; ')}.` : '',
    history.length ? `History: ${history.join('; ')}.` : 'History: none recorded.',
    params.riskTier ? `Risk: ${params.riskTier}.` : '',
    `Call ${params.phone}.`,
  ];
  return parts.filter(Boolean).join(' ').slice(0, 600);
}
