import {
  ASSESSMENT_VERSION,
  DRIVERS,
  MAX_SCORE,
  ONLINE_QUESTIONS,
  QUESTIONS,
  READINESS,
  SECTIONS,
  type AnswerMap,
  type Derived,
  type DriverKey,
} from './question-bank';

/** Score bands (out of 32), as on the profile's scale. */
export const LEVELS = [
  {
    key: 'low',
    label: 'Low',
    min: 0,
    max: 7,
    title: 'Low metabolic-weight pattern',
    summary:
      'Your metabolism looks to be working well. Only a few mild patterns showed up, which is a strong position to build lasting habits from.',
  },
  {
    key: 'mild',
    label: 'Mild',
    min: 8,
    max: 12,
    title: 'Mild metabolic-weight pattern',
    summary:
      'A couple of patterns linked to metabolically driven weight gain showed up. Small, steady changes usually move them.',
  },
  {
    key: 'moderate',
    label: 'Moderate',
    min: 13,
    max: 20,
    title: 'Moderate metabolic-weight pattern',
    summary:
      "Several patterns often seen in metabolically driven weight gain are showing up together. They're very workable, and they respond best when they're tackled together, not one at a time.",
  },
  {
    key: 'high',
    label: 'High',
    min: 21,
    max: 32,
    title: 'High metabolic-weight pattern',
    summary:
      'Most of the patterns linked to metabolically driven weight gain are showing up, so your metabolism is likely working against you. This is common and treatable, and it needs a careful, physician-led plan.',
  },
] as const;
export type LevelKey = (typeof LEVELS)[number]['key'];

export type DriverLevel = 'low' | 'mild' | 'notable' | 'high';
const driverLevel = (score: number): DriverLevel =>
  score >= 4 ? 'high' : score >= 3 ? 'notable' : score >= 2 ? 'mild' : 'low';

/** The products a profile can recommend (commerce slugs: see commerce's sample products). */
export const OFFERS = {
  'fit-consultation': {
    kind: 'consultation',
    title: 'Metabolic Reset Fit Consultation',
    blurb: 'A 30-minute video call with Dr. Dieter to check whether the 12-week Reset fits you.',
  },
  'strategy-consultation': {
    kind: 'consultation',
    title: 'Weight & Metabolic Strategy Consultation',
    blurb: 'A 75-minute review of your history, habits and health markers, with a written plan.',
  },
  'complete-course': {
    kind: 'course',
    title: 'Complete Course',
    blurb: 'All 13 modules on video and reading, on your schedule.',
  },
  'metabolism-masterclass': {
    kind: 'course',
    title: 'Metabolism Masterclass',
    blurb: 'One class on why weight settles around the middle, and the first three changes.',
  },
  '12-week-reset': {
    kind: 'program',
    title: '12-Week Metabolic Reset',
    blurb: 'Weekly live sessions with Dr. Dieter and a small group, plus the Complete Course.',
  },
} as const;
export type OfferSlug = keyof typeof OFFERS;

export interface ScoredAnswer {
  questionKey: string;
  value: unknown;
  skipped: boolean;
}

export interface Profile {
  version: number;
  /** preliminary = only the online half; complete = all answered or Dr. Dieter finished it. */
  stage: 'preliminary' | 'complete';
  answered: number;
  total: number;
  onlineAnswered: number;
  onlineTotal: number;
  score: number;
  maxScore: number;
  level: { key: LevelKey; label: string; title: string; summary: string; min: number; max: number };
  scale: { key: LevelKey; label: string; min: number; max: number }[];
  drivers: {
    key: DriverKey;
    label: string;
    description: string;
    /** 0–5 in steps of 0.5; null = nothing answered that feeds it yet. */
    score: number | null;
    level: DriverLevel | null;
  }[];
  standsOut: { headline: string; drivers: DriverKey[] };
  primaryGoal: { key: string; label: string } | null;
  readiness: { score: number; label: string } | null;
  measurements: Derived & { heightCm?: number; weightKg?: number; goalWeightKg?: number };
  flags: {
    highBloodPressure: boolean;
    onBloodPressureMedication: boolean;
    medicationName: string | null;
  };
  banners: { key: string; title: string; text: string }[];
  recommendation: {
    primary: { slug: OfferSlug; reasons: string[] } & (typeof OFFERS)[OfferSlug];
    alternatives: ({ slug: OfferSlug } & (typeof OFFERS)[OfferSlug])[];
  };
  /** "What you told us": one line per section answered. */
  summary: { section: string; title: string; lines: string[] }[];
}

const offer = (slug: OfferSlug) => ({ slug, ...OFFERS[slug] });

const joinNames = (names: string[]) =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * Scores answers into a Metabolic-Weight Profile. Pure: the same answers always give the same
 * profile, so it can be recomputed any time (after an edit, or when Dr. Dieter adds the call
 * answers).
 */
export function buildProfile(
  rows: ScoredAnswer[],
  options: { completedByDoctor?: boolean } = {},
): Profile {
  const answers: AnswerMap = {};
  for (const row of rows) if (!row.skipped) answers[row.questionKey] = row.value;

  let score = 0;
  const driverTotals = new Map<DriverKey, { value: number; max: number }>();
  const derived: Derived = {};
  for (const question of QUESTIONS) {
    const value = answers[question.key];
    if (value === undefined) continue;
    Object.assign(derived, question.derive?.(value, answers) ?? {});
    const contribution = question.score?.(value, answers);
    if (!contribution) continue;
    score += contribution.points;
    for (const part of contribution.drivers) {
      const total = driverTotals.get(part.driver) ?? { value: 0, max: 0 };
      driverTotals.set(part.driver, { value: total.value + part.value, max: total.max + part.max });
    }
  }
  score = Math.min(Math.round(score), MAX_SCORE);
  const level = LEVELS.find((l) => score >= l.min && score <= l.max) ?? LEVELS[0];

  const drivers = (Object.keys(DRIVERS) as DriverKey[]).map((key) => {
    const total = driverTotals.get(key);
    const value =
      total && total.max > 0 ? Math.round(((5 * total.value) / total.max) * 2) / 2 : null;
    return {
      key,
      ...DRIVERS[key],
      score: value,
      level: value === null ? null : driverLevel(value),
    };
  });
  const top = drivers
    .filter((d) => d.score !== null && d.score >= 3)
    .sort((a, b) => b.score! - a.score!)
    .slice(0, 3);
  const standsOut = {
    headline:
      top.length > 0
        ? `Your weight is driven by ${joinNames(top.map((d) => d.label.toLowerCase()))}.`
        : 'Your metabolism is in good shape. A few habits are worth fine-tuning.',
    drivers: top.map((d) => d.key),
  };

  const answeredKeys = new Set(rows.filter((r) => !r.skipped).map((r) => r.questionKey));
  const answered = QUESTIONS.filter((q) => answeredKeys.has(q.key)).length;
  const onlineAnswered = ONLINE_QUESTIONS.filter((q) => answeredKeys.has(q.key)).length;

  const goal = answers.main_goal as string | undefined;
  const goalQuestion = QUESTIONS.find((q) => q.key === 'main_goal')!;
  const readinessValue = answers.readiness as number | undefined;
  const body = answers.body as { heightCm: number; weightKg: number } | undefined;
  const measurements = answers.measurements as { goalWeightKg?: number } | undefined;
  const bp = answers.high_blood_pressure as
    { answer: 'yes' | 'no'; medication?: string; medicationName?: string } | undefined;
  const onMedication = bp?.answer === 'yes' && bp.medication === 'yes_prescribed';

  const banners = onMedication
    ? [
        {
          key: 'keep_taking_medication',
          title: 'Keep taking your medication as prescribed',
          text: "You mentioned blood-pressure medication. Please don't change it before Dr. Dieter has reviewed your plan.",
        },
      ]
    : [];

  // Low → learn at your own pace; mild/moderate → the short call; high → the long call.
  const primary: OfferSlug =
    level.key === 'low'
      ? 'complete-course'
      : level.key === 'high'
        ? 'strategy-consultation'
        : 'fit-consultation';
  const alternatives: OfferSlug[] =
    primary === 'complete-course'
      ? ['fit-consultation', 'metabolism-masterclass']
      : primary === 'strategy-consultation'
        ? ['fit-consultation', 'complete-course']
        : ['strategy-consultation', 'complete-course'];
  const reasons = [
    `Your ${level.label.toLowerCase()} pattern (${score} of ${MAX_SCORE})${
      top.length > 0
        ? ` has ${top.length} driver${top.length === 1 ? '' : 's'} working together`
        : ''
    }.`,
    ...(bp?.answer === 'yes'
      ? [
          `You flagged high blood pressure${onMedication ? ' and medication' : ''}, so Dr. Dieter will review your history.`,
        ]
      : []),
    ...(readinessValue && readinessValue >= 4
      ? [`You're ready to change (${readinessValue} of 5).`]
      : []),
  ];

  const summary = SECTIONS.map((section) => ({
    section: section.key,
    title: section.title,
    lines: QUESTIONS.filter((q) => q.section === section.key && answers[q.key] !== undefined).map(
      (q) => q.summarize(answers[q.key], answers),
    ),
  })).filter((s) => s.lines.length > 0);

  return {
    version: ASSESSMENT_VERSION,
    stage: options.completedByDoctor || answered === QUESTIONS.length ? 'complete' : 'preliminary',
    answered,
    total: QUESTIONS.length,
    onlineAnswered,
    onlineTotal: ONLINE_QUESTIONS.length,
    score,
    maxScore: MAX_SCORE,
    level: {
      key: level.key,
      label: level.label,
      title: level.title,
      summary: level.summary,
      min: level.min,
      max: level.max,
    },
    scale: LEVELS.map(({ key, label, min, max }) => ({ key, label, min, max })),
    drivers,
    standsOut,
    primaryGoal: goal
      ? { key: goal, label: goalQuestion.options!.find((o) => o.value === goal)!.label }
      : null,
    readiness: readinessValue
      ? { score: readinessValue, label: READINESS[readinessValue - 1]!.label }
      : null,
    measurements: {
      ...derived,
      ...(body ? { heightCm: body.heightCm, weightKg: body.weightKg } : {}),
      ...(measurements?.goalWeightKg ? { goalWeightKg: measurements.goalWeightKg } : {}),
    },
    flags: {
      highBloodPressure: bp?.answer === 'yes',
      onBloodPressureMedication: onMedication,
      medicationName: onMedication ? (bp.medicationName ?? null) : null,
    },
    banners,
    recommendation: {
      primary: { ...offer(primary), reasons },
      alternatives: alternatives.map(offer),
    },
    summary,
  };
}
