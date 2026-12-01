import { describe, expect, it } from 'vitest';
import { doctorDraft, isUrgentQuestion, relatedLessons } from '../src/services/aiFollowUp';

// The clinic's published lessons (Dec 2026), as the endpoint passes them in
const LESSONS = [
  { id: 'a1', title: 'Nutrition During Pregnancy', content_type: null, video_url: null },
  { id: 'v1', title: 'Nutrition in Pregnancy', content_type: 'video', video_url: 'https://youtu.be/x' },
  { id: 'v2', title: 'Dressing in pregnancy', content_type: 'video', video_url: 'https://youtu.be/y' },
  { id: 'v3', title: 'How to prepare for breastfeeding', content_type: 'video', video_url: 'https://youtu.be/z' },
  { id: 'v4', title: 'Benefits of breastfeeding', content_type: 'video', video_url: 'https://youtu.be/w' },
  { id: 'v5', title: 'Hygiene practices and Malaria in Pregnancy', content_type: 'video', video_url: 'https://youtu.be/m' },
  { id: 'v6', title: 'Newborn Vaccination', content_type: 'video', video_url: 'https://youtu.be/n' },
  { id: 'a2', title: 'Managing Morning Sickness', content_type: null, video_url: null },
  { id: 'v7', title: 'Exercise and Harmful practices in pregnancy', content_type: 'video', video_url: 'https://youtu.be/e' },
];

describe('urgent doctor link', () => {
  it.each([
    'I am 5 weeks pregnant and I have light spotting with cramps',
    'Blood dey comot for my private part',
    'I am seeing small blood on my pant this morning with mild cramps. Is it serious?',
    'I see blood on my pad',
    'My water broke but no pain',
    'My baby is not moving like before',
    'Pikin no dey move since morning',
    'I have a severe headache and my eyes are blurry',
    'I fell and hit my belly',
    'I cannot keep anything down, I vomit everything',
    'My body dey hot well well, I think na fever',
    'My face and hands are swollen',
  ])('flags danger signs: %s', (q) => {
    expect(isUrgentQuestion(q)).toBe(true);
  });

  it.each([
    'What foods are good for me in pregnancy?',
    'I fit chop egg when I dey pregnant?', // "fit" = can, not fits
    'My gums are bleeding when I brush, is it normal?',
    'I get nose bleeding sometimes',
    'Can I wear heels at 20 weeks?',
    'Why do I feel sleepy all the time?',
  ])('does not flag routine questions: %s', (q) => {
    expect(isUrgentQuestion(q)).toBe(false);
  });

  it('flags when the answer opens by sending her to the hospital now', () => {
    expect(isUrgentQuestion('Is this normal?', 'Please go to the hospital now. This needs to be checked.')).toBe(true);
    expect(isUrgentQuestion('Is this normal?', 'Go hospital now now, no wait.')).toBe(true);
    expect(isUrgentQuestion('Is this normal?', 'Hi Gloria, this should be checked by your clinic today.')).toBe(true);
  });

  it('ignores a warning-sign list further down a routine answer', () => {
    const routine = `${'Feeling sleepy is common in early pregnancy. '.repeat(8)}If you notice bleeding, go to the hospital right away.`;
    expect(isUrgentQuestion('Why am I sleepy?', routine)).toBe(false);
  });

  it('pre-fills the doctor chat with her question', () => {
    expect(doctorDraft('  Can I take paracetamol? ')).toBe('I asked 9Care AI: "Can I take paracetamol?". Can a doctor advise me?');
  });
});

describe('related lessons', () => {
  it('puts the clinic video first, then the article', () => {
    expect(relatedLessons('What foods should I eat?', LESSONS)).toEqual([
      { id: 'v1', title: 'Nutrition in Pregnancy', type: 'video' },
      { id: 'a1', title: 'Nutrition During Pregnancy', type: 'article' },
    ]);
  });

  it('understands Pidgin', () => {
    expect(relatedLessons('Wetin I fit chop make my pikin strong?', LESSONS).map((l) => l.id)).toContain('v1');
  });

  it.each([
    ['How do I prepare to breastfeed?', ['v3', 'v4']],
    ['Can I wear tight clothes?', ['v2']],
    ['How do I avoid malaria?', ['v5']],
    ['When will my baby get vaccines?', ['v6']],
    ['I vomit every morning', ['a2']],
    ['Is it safe to drink agbo?', ['v7']],
  ])('%s', (q, ids) => {
    expect(relatedLessons(q, LESSONS).map((l) => l.id)).toEqual(ids);
  });

  it('suggests nothing when no lesson fits', () => {
    expect(relatedLessons('Why do I feel sleepy all the time?', LESSONS)).toEqual([]);
  });

  it('shows at most two', () => {
    expect(relatedLessons('food and breastfeeding and malaria', LESSONS)).toHaveLength(2);
  });

  it('only offers lessons it was given (her stage)', () => {
    expect(relatedLessons('How do I prepare to breastfeed?', LESSONS.filter((l) => !/breast/i.test(l.title)))).toEqual([]);
  });
});
