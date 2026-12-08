import { describe, it, expect } from 'vitest';
import { toPlainText } from '../src/utils/plainText';

describe('toPlainText (AI replies shown in plain-text chat windows)', () => {
  it('removes heading and bold markers but keeps the structure and the words', () => {
    const md = [
      '## Assessment',
      'This is **severe pre-eclampsia** (BP **160/110 mmHg**, proteinuria *3+*).',
      '',
      '### Management',
      '1. Give **magnesium sulfate** 4 g IV loading dose [WHO 2011, p. 12]',
      '* Labetalol 20 mg IV',
      '+ Nifedipine 10 mg PO',
      '---',
      '#### Red flags',
    ].join('\n');
    expect(toPlainText(md)).toBe(
      [
        'Assessment:',
        'This is severe pre-eclampsia (BP 160/110 mmHg, proteinuria 3+).',
        '',
        'Management:',
        '1. Give magnesium sulfate 4 g IV loading dose [WHO 2011, p. 12]',
        '- Labetalol 20 mg IV',
        '- Nifedipine 10 mg PO',
        '',
        'Red flags:',
      ].join('\n')
    );
  });

  it('turns tables into readable rows', () => {
    const md = '| Drug | Dose |\n|---|---|\n| MgSO4 | 4 g IV |';
    expect(toPlainText(md)).toBe('Drug; Dose\nMgSO4; 4 g IV');
  });

  it('keeps arithmetic, citations and ordinary punctuation', () => {
    const text = 'BMI = 70 / (1.6 * 1.6) = 27.3; see [1] and section 4.2. G3P2 at 34 weeks.';
    expect(toPlainText(text)).toBe(text);
  });

  it('removes code formatting and keeps link targets', () => {
    expect(toPlainText('Use `PCV < 30%`.\n```\nHb 9.8\n```\nSee [WHO ANC](https://www.who.int/anc).')).toBe(
      'Use PCV < 30%.\n\nHb 9.8\n\nSee WHO ANC (https://www.who.int/anc).'
    );
  });

  it('leaves plain text alone', () => {
    const text = 'Assessment:\n- BP 150/100\n\nManagement:\n1. Repeat BP in 15 minutes';
    expect(toPlainText(text)).toBe(text);
  });
});
