/**
 * What the patient sees under a 9Care AI answer (clinical team's deliverables, Dec 2026):
 *  - a way to reach a doctor, shown as urgent when the question describes a danger sign
 *    or the answer tells her to go to the hospital now;
 *  - up to two of the clinic's own lessons (videos first) that fit her question and stage.
 * Plain keyword rules (English and Nigerian Pidgin), so the result is predictable and testable.
 */

// Danger signs in her own words (WHO / clinic danger-sign list), English and Pidgin
const URGENT_QUESTION_RE = new RegExp(
  [
    // Not bleeding gums or a nosebleed
    '(?<!(?:nose|gums?) ?(?:are |is |dey )?)bleed(?!\\w* (?:gums?|from (?:my |the |her )?(?:gums?|nose)))', 'blood (?:dey )?(?:comot|come out|coming out|from (?:my|the) (?:vagina|private))', 'spotting', 'dey see blood',
    '\\bsee(?:ing|n)? (?:small |some |a little |little |any |small small )?blood', '\\bsmall blood\\b', 'blood (?:on|in) (?:my )?(?:pants?|panties|pad|underwear|cloth|urine)',
    'severe (?:headache|head ?ache|belly|abdominal|stomach|pain)', 'head dey (?:bang|pain|split)',
    // "fit" alone is Pidgin for "can" ("I fit chop egg?"), so only "fits" after a verb
    'blur', 'eye dey (?:dark|blur)', 'convuls', '(?:had|having|get|got|dey get|dey have) fits\\b', 'seizure', 'jerking',
    'water (?:has |don )?(?:broke|break|burst|leak|dey (?:comot|leak|pour))', '(?:fluid|water) (?:is )?(?:leaking|coming out|dey comot)',
    "(?:baby|pikin)(?: is| dey|'s)? (?:not|no|never|stop(?:ped)?) (?:moving|move|kick)", "(?:baby|pikin) (?:is )?moving less", "(?:baby|pikin) (?:never|no|not) (?:dey )?move", "(?:can't|cannot|can not|don't) feel (?:my |the )?baby",
    'fever', 'body (?:dey|is) (?:hot|very hot)', 'faint', 'collapse', 'pass(?:ed)? out',
    '\\b(?:fell|fall|fallen|hit)\\b.{0,30}(?:belly|stomach|tummy)', '(?:can(?:no|\')t|unable to|no fit) keep (?:any ?thing|food|water|fluids?) down', 'vomit(?:ing)? (?:everything|blood|all)',
    'chest pain', '(?:hard|difficult|trouble|cannot|can\'t) (?:to )?breath', 'not breathing', 'no dey breathe',
    '(?:face|hands?) (?:is |are )?(?:swell|swollen)', 'swell(?:ing|ed)? (?:face|hands?)',
  ].join('|'),
  'i'
);

// The answer itself sends her to care now
const URGENT_ANSWER_RE =
  /\b(?:go|get|come)(?: straight)? to (?:the |your |a )?(?:nearest )?(?:hospital|clinic|emergency|labour ward)[^.\n]{0,40}\b(?:now|immediately|right away|right now|today)\b|\bgo hospital (?:now|sharp sharp|immediately|today)\b|\b(?:checked|seen|examined) (?:by|at) (?:your |the )?(?:clinic|hospital|doctor|midwife)[^.\n]{0,20}\btoday\b|\b(?:call|dial) (?:an )?(?:ambulance|emergency)\b/i;

export function isUrgentQuestion(question: string, answer = ''): boolean {
  // The prompt tells the AI to open with "go to the hospital now" for a danger sign, so only its
  // opening counts (warning-sign lists later in a routine answer do not)
  return URGENT_QUESTION_RE.test(question) || URGENT_ANSWER_RE.test(answer.slice(0, 250));
}

/** Pre-filled text for the doctor chat */
export function doctorDraft(question: string): string {
  return `I asked 9Care AI: "${question.trim().slice(0, 400)}". Can a doctor advise me?`;
}

interface Topic {
  /** Words in her question */
  ask: RegExp;
  /** Lesson titles that cover it */
  lesson: RegExp;
}

const TOPICS: Topic[] = [
  { ask: /\b(?:food|foods|eat|eating|diet|nutrition|meal|meals|chop|hungry|hunger|fruits?|vegetables?|weight|appetite|crav\w*|anaemi\w*|anemi\w*|blood level|iron|snack\w*)\b/i, lesson: /nutrition/i },
  { ask: /\b(?:dress|dressing|clothes?|clothing|wear|wearing|shoes?|heels|bra|wrapper|tight)\b/i, lesson: /dressing/i },
  { ask: /breast ?feed|breast ?milk|\bbreasts?\b|\bnipples?\b|\blatch|colostrum|give (?:the |my )?(?:baby|pikin) (?:breast|milk)|\bsuck/i, lesson: /breast/i },
  { ask: /\b(?:hiv|aids|pmtct|arvs?|retroviral)\b/i, lesson: /\bhiv\b/i },
  { ask: /exercis|\bwalk(?:ing)?\b|\bgym\b|work ?out|yoga|lift(?:ing)?\b|heavy load|herbs?\b|herbal|\bagbo\b|alcohol|smok|harmful|concoction/i, lesson: /exercise|harmful/i },
  { ask: /malaria|mosquito|\bnets?\b|hygiene|\bbath|\bwash|\bclean|toilet|infection/i, lesson: /hygiene|malaria/i },
  { ask: /vaccin|immuni[sz]|\bbcg\b|polio|\bjabs?\b|injection for (?:the |my )?(?:baby|pikin)/i, lesson: /vaccin/i },
  { ask: /nausea|vomit|morning sickness|throw(?:ing)? up|feel(?:ing)? sick/i, lesson: /morning sickness/i },
  { ask: /\bkick|baby (?:move|moving|movement)|pikin (?:dey )?move/i, lesson: /baby move/i },
  { ask: /labou?r|contraction|\bpush(?:ing)?\b|due date|\bedd\b/i, lesson: /labou?r/i },
  { ask: /hospital bag|\bpack(?:ing)?\b|things to (?:take|bring|carry)|what to (?:take|bring|carry)/i, lesson: /hospital bag/i },
  { ask: /antenatal|\banc\b|booking|first visit|\bscan\b|ultrasound/i, lesson: /antenatal visit|anomaly scan/i },
  { ask: /danger signs?|warning signs?/i, lesson: /danger signs/i },
  { ask: /after (?:delivery|birth|i (?:give|gave) birth|i born)|postpartum|post-partum|lochia|stitches/i, lesson: /postpartum/i },
  { ask: /birth plan/i, lesson: /birth plan/i },
  { ask: /what (?:should|must|do) i (?:know|do)|first (?:time|pregnancy)|\btips\b/i, lesson: /what you must know|understanding your first trimester/i },
];

export interface LessonLink {
  id: string;
  title: string;
  type: 'video' | 'article';
}

interface LessonRow {
  id: string;
  title: string;
  content_type?: string | null;
  video_url?: string | null;
}

/**
 * The clinic's lessons that fit her question, videos first, at most `max`.
 * `lessons` must already be filtered to published lessons she can open (her stage, with content).
 */
export function relatedLessons(question: string, lessons: LessonRow[], max = 2): LessonLink[] {
  const topics = TOPICS.filter((t) => t.ask.test(question));
  if (!topics.length) return [];
  const isVideo = (l: LessonRow) => l.content_type === 'video' || !!l.video_url;
  return lessons
    .map((l) => ({ l, topic: topics.findIndex((t) => t.lesson.test(l.title)) }))
    .filter((x) => x.topic > -1)
    // Videos first, then the topic her question matched first
    .sort((a, b) => Number(isVideo(b.l)) - Number(isVideo(a.l)) || a.topic - b.topic)
    .slice(0, max)
    .map(({ l }) => ({ id: l.id, title: l.title, type: isVideo(l) ? 'video' : 'article' }));
}
