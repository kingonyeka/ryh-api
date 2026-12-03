import { z } from 'zod';

/**
 * The Metabolic-Weight assessment: 12 questions in two halves.
 *
 *   online  6 questions the member answers on the website (anyone, before an account exists).
 *           They give a preliminary profile ("Assessment only · not yet reviewed").
 *   call    6 questions from Dr. Dieter's bank, asked out loud during the consultation. Staff
 *           record the answers (later: the AI notetaker drafts them from the transcript and
 *           Dr. Dieter confirms). With all 12, the profile is complete.
 *
 * Scoring (draft, for Dr. Dieter to approve): every answer gives points towards a total out of
 * 32, and feeds one or more of 6 drivers (each shown 0–5). Changing a rule here changes new
 * results only; saved profiles keep the version they were scored with.
 */
export const ASSESSMENT_VERSION = 1;
export const MAX_SCORE = 32;

export type QuestionSource = 'online' | 'call';

export const DRIVERS = {
  belly_waist: {
    label: 'Belly & waist',
    description: 'Weight settles around your middle, even when the rest changes.',
  },
  blood_sugar: {
    label: 'Blood sugar',
    description: 'Energy dips after meals and signs of strain on blood sugar or blood pressure.',
  },
  cravings: {
    label: 'Cravings',
    description: 'Strong cravings most days, often in the afternoon or evening.',
  },
  energy_crashes: {
    label: 'Energy crashes',
    description: 'Tired after meals or by mid-afternoon; sleep and activity play in.',
  },
  weight_history: {
    label: 'Weight history',
    description: 'Several past attempts that worked for a while, then stalled.',
  },
  life_stage: {
    label: 'Life stage',
    description: 'Age and hormonal changes that make weight harder to shift.',
  },
} as const;
export type DriverKey = keyof typeof DRIVERS;

export const SECTIONS = [
  { key: 'goals_body', title: 'Goals & body', source: 'online' },
  { key: 'history_health', title: 'History & health', source: 'online' },
  { key: 'eating_habits', title: 'Eating habits', source: 'online' },
  { key: 'lifestyle', title: 'Lifestyle', source: 'call' },
  { key: 'measurements', title: 'Measurements', source: 'call' },
] as const;
export type SectionKey = (typeof SECTIONS)[number]['key'];

export interface Option {
  value: string;
  label: string;
  description?: string;
}

/** What one answer contributes to the score and the drivers. */
export interface Contribution {
  points: number;
  maxPoints: number;
  drivers: { driver: DriverKey; value: number; max: number }[];
}

/** Values worked out from answers, shown back to the member (e.g. BMI as they type). */
export interface Derived {
  bmi?: number;
  age?: number;
  waistToHeight?: number;
}

/** Everything already answered, for questions that need another answer (waist ÷ height). */
export type AnswerMap = Partial<Record<string, unknown>>;

export interface Question<T = unknown> {
  key: string;
  source: QuestionSource;
  section: SectionKey;
  /** Order within the whole assessment (1–12). */
  position: number;
  type: 'single' | 'multi' | 'scale' | 'body' | 'condition' | 'measurements' | 'lifestyle';
  prompt: string;
  help?: string;
  options?: Option[];
  /** Extra fields for structured questions, for the frontend. */
  fields?: Record<string, unknown>;
  /** "Prefer not to say": the answer is kept as skipped and never scored. */
  allowPreferNotToSay?: boolean;
  schema: z.ZodType<T>;
  /** How this answer scores. Undefined = it doesn't (e.g. the main goal). */
  score?: (value: T, answers: AnswerMap) => Contribution;
  derive?: (value: T, answers: AnswerMap) => Derived;
  /** One short line for "What you told us" and the PDF. */
  summarize: (value: T, answers: AnswerMap) => string;
}

const define = <T>(question: Question<T>) => question as unknown as Question;
const oneOf = <V extends string>(options: readonly { value: V }[]) =>
  z.enum(options.map((o) => o.value) as [V, ...V[]]);
const labelOf = (options: readonly Option[], value: string) =>
  options.find((o) => o.value === value)?.label ?? value;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Points from the first band whose upper bound is above `value`. */
const band = (value: number, bands: [upTo: number, points: number][], otherwise: number) =>
  bands.find(([upTo]) => value < upTo)?.[1] ?? otherwise;

export const ageOn = (dateOfBirth: string, today = new Date()) => {
  const [y, m, d] = dateOfBirth.split('-').map(Number) as [number, number, number];
  let age = today.getUTCFullYear() - y;
  if (today.getUTCMonth() + 1 < m || (today.getUTCMonth() + 1 === m && today.getUTCDate() < d)) {
    age -= 1;
  }
  return age;
};

export const bmiOf = (heightCm: number, weightKg: number) =>
  round1(weightKg / (heightCm / 100) ** 2);

// ── 1. main goal ─────────────────────────────────────────────────────────────────────────────
const GOALS = [
  {
    value: 'lose_weight',
    label: 'Lose weight and keep it off',
    description: 'A plan that lasts beyond the first month',
  },
  {
    value: 'health_markers',
    label: 'Improve my health markers',
    description: 'Blood pressure, blood sugar, cholesterol',
  },
  {
    value: 'more_energy',
    label: 'Have more energy',
    description: 'Feel lighter and less tired day to day',
  },
  {
    value: 'understand_metabolism',
    label: 'Understand my metabolism',
    description: 'Learn why past attempts stalled',
  },
] as const;

// ── 2. body ──────────────────────────────────────────────────────────────────────────────────
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Not a real date')
  .refine((value) => {
    const age = ageOn(value);
    return age >= 18 && age <= 110;
  }, 'You need to be 18 or over');

const bodySchema = z.object({
  /** Always metric; the app converts ft/in and lb before sending. */
  heightCm: z.number().min(100).max(250),
  weightKg: z.number().min(30).max(350),
  dateOfBirth: isoDate,
  /** How the member typed it, so the app shows it back the same way. */
  units: z.enum(['metric', 'imperial']).default('metric'),
});

// ── 3. what they've tried ────────────────────────────────────────────────────────────────────
const TRIED = [
  { value: 'calorie_counting', label: 'Calorie counting' },
  { value: 'keto_low_carb', label: 'Keto or low-carb' },
  { value: 'intermittent_fasting', label: 'Intermittent fasting' },
  { value: 'gym_trainer', label: 'Gym or personal trainer' },
  { value: 'prescription_medication', label: 'Prescription medication' },
  { value: 'meal_replacement', label: 'Meal-replacement shakes' },
  { value: 'weight_loss_app', label: 'Weight-loss app' },
  { value: 'group_program', label: 'Group program' },
  { value: 'supplements', label: 'Supplements' },
  { value: 'nothing_yet', label: 'Nothing yet' },
  { value: 'something_else', label: 'Something else' },
] as const;
const triedSchema = z
  .array(oneOf(TRIED))
  .min(1, 'Pick at least one, or skip')
  .transform((values) => [...new Set(values)])
  .refine(
    (values) => !(values.includes('nothing_yet') && values.length > 1),
    '"Nothing yet" can\'t be combined with other answers',
  );

// ── 4. blood pressure ────────────────────────────────────────────────────────────────────────
const MEDICATION = [
  { value: 'yes_prescribed', label: 'Yes, prescribed' },
  { value: 'no', label: 'No' },
  { value: 'not_sure', label: 'Not sure' },
] as const;
const conditionSchema = z
  .object({
    answer: z.enum(['yes', 'no']),
    medication: oneOf(MEDICATION).optional(),
    medicationName: z.string().trim().max(200).optional(),
  })
  .transform((v) => (v.answer === 'no' ? { answer: 'no' as const } : v));

// ── 5. late-night eating ─────────────────────────────────────────────────────────────────────
const LATE_EATING = [
  { value: '1', label: 'Never', description: 'Almost never after 9 pm' },
  { value: '2', label: 'Rarely', description: 'About once a week' },
  { value: '3', label: 'Sometimes', description: 'About 2 nights a week' },
  { value: '4', label: 'Often', description: 'About 3–5 nights a week' },
  { value: '5', label: 'Most nights', description: '6 or 7 nights a week' },
] as const;
const scaleSchema = z.coerce.number().int().min(1).max(5);

// ── 6. eating to cope ────────────────────────────────────────────────────────────────────────
const EMOTIONAL = [
  { value: 'rarely_never', label: 'Rarely or never' },
  { value: 'sometimes', label: 'Sometimes' },
  { value: 'often', label: 'Often' },
  { value: 'most_days', label: 'Most days' },
] as const;
const EMOTIONAL_POINTS = { rarely_never: 0, sometimes: 1, often: 2, most_days: 3 } as const;

// ── call questions ───────────────────────────────────────────────────────────────────────────
const measurementsSchema = z.object({
  waistCm: z.number().min(40).max(250),
  /** Agreed with Dr. Dieter; optional. */
  goalWeightKg: z.number().min(30).max(350).optional(),
  /** Measured on the call or at home; optional. */
  bloodPressure: z
    .string()
    .regex(/^\d{2,3}\/\d{2,3}$/, 'Like 142/90')
    .optional(),
});

const ENERGY = [
  { value: '1', label: 'Never' },
  { value: '2', label: 'Rarely' },
  { value: '3', label: 'A few times a week' },
  { value: '4', label: 'Most days' },
  { value: '5', label: 'Every day' },
] as const;

const LEVELS3 = [
  { value: 'low', label: 'Low' },
  { value: 'moderate', label: 'Moderate' },
  { value: 'high', label: 'High' },
] as const;
const lifestyleSchema = z.object({
  activity: oneOf(LEVELS3),
  sleepHours: z.number().min(2).max(14),
  stress: oneOf(LEVELS3),
});

const LIFE_STAGE = [
  { value: 'none', label: 'Nothing in particular' },
  { value: 'perimenopause', label: 'Perimenopause' },
  { value: 'menopause', label: 'Menopause or after' },
  { value: 'low_testosterone', label: 'Low testosterone' },
  { value: 'postpartum', label: 'After pregnancy' },
] as const;

const BLOOD_SUGAR = [
  { value: 'normal', label: 'Normal when last checked' },
  { value: 'not_checked', label: 'Never checked' },
  { value: 'borderline', label: 'Borderline or prediabetes' },
  { value: 'diabetes', label: 'Type 2 diabetes' },
] as const;
const BLOOD_SUGAR_POINTS = { normal: 0, not_checked: 1, borderline: 2, diabetes: 2 } as const;

export const READINESS = [
  { value: '1', label: 'Not ready yet' },
  { value: '2', label: 'Thinking about it' },
  { value: '3', label: 'Getting ready' },
  { value: '4', label: 'Ready to change' },
  { value: '5', label: 'All in' },
] as const;

const heightOf = (answers: AnswerMap) =>
  (answers.body as { heightCm?: number } | undefined)?.heightCm;

// ── the bank ─────────────────────────────────────────────────────────────────────────────────
export const QUESTIONS: Question[] = [
  define({
    key: 'main_goal',
    source: 'online',
    section: 'goals_body',
    position: 1,
    type: 'single',
    prompt: "What's your main goal?",
    help: 'Pick the one that matters most right now. You can add more later.',
    options: [...GOALS],
    schema: oneOf(GOALS),
    summarize: (v) => labelOf(GOALS, v),
  }),
  define({
    key: 'body',
    source: 'online',
    section: 'goals_body',
    position: 2,
    type: 'body',
    prompt: 'How tall are you, and what do you weigh today?',
    help: 'A rough number is fine. This stays private.',
    fields: {
      heightCm: { min: 100, max: 250 },
      weightKg: { min: 30, max: 350 },
      dateOfBirth: { format: 'YYYY-MM-DD', minAge: 18 },
      units: ['metric', 'imperial'],
    },
    schema: bodySchema,
    derive: (v) => ({ bmi: bmiOf(v.heightCm, v.weightKg), age: ageOn(v.dateOfBirth) }),
    score: (v) => {
      const age = ageOn(v.dateOfBirth);
      const bmiPoints = band(
        bmiOf(v.heightCm, v.weightKg),
        [
          [25, 0],
          [30, 2],
          [35, 4],
          [40, 5],
        ],
        6,
      );
      return {
        points: bmiPoints,
        maxPoints: 6,
        drivers: [
          { driver: 'belly_waist', value: bmiPoints, max: 6 },
          {
            driver: 'life_stage',
            value: band(
              age,
              [
                [35, 0],
                [45, 1],
              ],
              2,
            ),
            max: 2,
          },
        ],
      };
    },
    summarize: (v) =>
      `${Math.round(v.heightCm)} cm · ${round1(v.weightKg)} kg · BMI ${bmiOf(v.heightCm, v.weightKg)} · age ${ageOn(v.dateOfBirth)}`,
  }),
  define({
    key: 'tried_before',
    source: 'online',
    section: 'history_health',
    position: 3,
    type: 'multi',
    prompt: 'What have you tried before?',
    help: 'Select all that apply. There are no wrong answers.',
    options: [...TRIED],
    schema: triedSchema,
    score: (v) => {
      const tried = v.filter((x) => x !== 'nothing_yet').length;
      const points = band(
        tried,
        [
          [1, 0],
          [2, 1],
          [4, 2],
        ],
        3,
      );
      return {
        points,
        maxPoints: 3,
        drivers: [{ driver: 'weight_history', value: points, max: 3 }],
      };
    },
    summarize: (v) => {
      const tried = v.filter((x) => x !== 'nothing_yet');
      return tried.length === 0
        ? 'Nothing tried yet'
        : `Tried ${tried.length} ${tried.length === 1 ? 'thing' : 'things'} before (${tried
            .map((x) => labelOf(TRIED, x).toLowerCase())
            .join(', ')})`;
    },
  }),
  define({
    key: 'high_blood_pressure',
    source: 'online',
    section: 'history_health',
    position: 4,
    type: 'condition',
    prompt: 'Do you have high blood pressure?',
    help: "Diagnosed by a clinician, or you've been told your readings are high.",
    options: [
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No' },
    ],
    fields: {
      medication: { prompt: 'Do you take medication for it?', options: MEDICATION },
      medicationName: { prompt: 'Which one? (optional)', maxLength: 200 },
    },
    schema: conditionSchema,
    score: (v) => ({
      points: v.answer === 'yes' ? 3 : 0,
      maxPoints: 3,
      drivers: [{ driver: 'blood_sugar', value: v.answer === 'yes' ? 3 : 0, max: 3 }],
    }),
    summarize: (v) =>
      v.answer === 'no'
        ? 'No high blood pressure'
        : [
            'High blood pressure',
            v.medication === 'yes_prescribed'
              ? `on medication${v.medicationName ? ` (${v.medicationName})` : ''}`
              : v.medication === 'no'
                ? 'no medication'
                : undefined,
          ]
            .filter(Boolean)
            .join(' · '),
  }),
  define({
    key: 'late_eating',
    source: 'online',
    section: 'eating_habits',
    position: 5,
    type: 'scale',
    prompt: 'How often do you eat late at night?',
    help: 'Think of anything more than a small snack after 9 pm.',
    options: [...LATE_EATING],
    schema: scaleSchema,
    score: (v) => ({
      points: v - 1,
      maxPoints: 4,
      drivers: [{ driver: 'cravings', value: v - 1, max: 4 }],
    }),
    summarize: (v) => `Late-night eating: ${labelOf(LATE_EATING, String(v)).toLowerCase()}`,
  }),
  define({
    key: 'emotional_eating',
    source: 'online',
    section: 'eating_habits',
    position: 6,
    type: 'single',
    prompt: 'Do you ever eat to cope with stress or emotions?',
    help: 'Lots of people do. Answer however feels right.',
    options: [...EMOTIONAL],
    allowPreferNotToSay: true,
    schema: oneOf(EMOTIONAL),
    score: (v) => ({
      points: EMOTIONAL_POINTS[v],
      maxPoints: 3,
      drivers: [{ driver: 'cravings', value: EMOTIONAL_POINTS[v], max: 3 }],
    }),
    summarize: (v) => `Eats to cope: ${labelOf(EMOTIONAL, v).toLowerCase()}`,
  }),

  define({
    key: 'measurements',
    source: 'call',
    section: 'measurements',
    position: 7,
    type: 'measurements',
    prompt: 'Waist, goal weight and blood pressure',
    help: 'Waist measured at belly-button level, breathing out normally.',
    fields: {
      waistCm: { min: 40, max: 250 },
      goalWeightKg: { min: 30, max: 350, optional: true },
      bloodPressure: { format: '142/90', optional: true },
    },
    schema: measurementsSchema,
    derive: (v, answers) => {
      const height = heightOf(answers);
      return height ? { waistToHeight: Math.round((v.waistCm / height) * 100) / 100 } : {};
    },
    score: (v, answers) => {
      const height = heightOf(answers);
      const points = height
        ? band(
            v.waistCm / height,
            [
              [0.5, 0],
              [0.6, 2],
            ],
            3,
          )
        : band(
            v.waistCm,
            [
              [88, 0],
              [102, 2],
            ],
            3,
          );
      return {
        points,
        maxPoints: 3,
        drivers: [{ driver: 'belly_waist', value: points, max: 3 }],
      };
    },
    summarize: (v) =>
      [
        `Waist ${Math.round(v.waistCm)} cm`,
        v.goalWeightKg ? `goal ${round1(v.goalWeightKg)} kg` : undefined,
        v.bloodPressure ? `blood pressure ${v.bloodPressure}` : 'blood pressure not measured yet',
      ]
        .filter(Boolean)
        .join(' · '),
  }),
  define({
    key: 'energy_crashes',
    source: 'call',
    section: 'lifestyle',
    position: 8,
    type: 'scale',
    prompt: 'How often do you feel an energy crash after meals or mid-afternoon?',
    options: [...ENERGY],
    schema: scaleSchema,
    score: (v) => {
      const points = band(
        v,
        [
          [3, 0],
          [4, 1],
          [5, 2],
        ],
        3,
      );
      return {
        points,
        maxPoints: 3,
        drivers: [{ driver: 'energy_crashes', value: points, max: 3 }],
      };
    },
    summarize: (v) => `Energy crashes: ${labelOf(ENERGY, String(v)).toLowerCase()}`,
  }),
  define({
    key: 'lifestyle',
    source: 'call',
    section: 'lifestyle',
    position: 9,
    type: 'lifestyle',
    prompt: 'Activity, sleep and stress',
    fields: {
      activity: { options: LEVELS3 },
      sleepHours: { min: 2, max: 14 },
      stress: { options: LEVELS3 },
    },
    schema: lifestyleSchema,
    score: (v) => {
      const activity = v.activity === 'low' ? 1 : 0;
      const sleep = v.sleepHours < 6.5 ? 1 : 0;
      const stress = v.stress === 'high' ? 1 : 0;
      return {
        points: activity + sleep + stress,
        maxPoints: 3,
        drivers: [
          { driver: 'energy_crashes', value: activity + sleep, max: 2 },
          { driver: 'cravings', value: stress, max: 1 },
        ],
      };
    },
    summarize: (v) =>
      `${labelOf(LEVELS3, v.activity)} activity · about ${round1(v.sleepHours)} h sleep · ${labelOf(LEVELS3, v.stress).toLowerCase()} stress`,
  }),
  define({
    key: 'life_stage',
    source: 'call',
    section: 'lifestyle',
    position: 10,
    type: 'single',
    prompt: 'Is anything about your stage of life affecting your weight?',
    options: [...LIFE_STAGE],
    schema: oneOf(LIFE_STAGE),
    score: (v) => {
      const points = v === 'none' ? 0 : 2;
      return { points, maxPoints: 2, drivers: [{ driver: 'life_stage', value: points, max: 2 }] };
    },
    summarize: (v) => `Life stage: ${labelOf(LIFE_STAGE, v).toLowerCase()}`,
  }),
  define({
    key: 'blood_sugar_history',
    source: 'call',
    section: 'measurements',
    position: 11,
    type: 'single',
    prompt: 'Has a doctor ever said anything about your blood sugar?',
    options: [...BLOOD_SUGAR],
    schema: oneOf(BLOOD_SUGAR),
    score: (v) => ({
      points: BLOOD_SUGAR_POINTS[v],
      maxPoints: 2,
      drivers: [{ driver: 'blood_sugar', value: BLOOD_SUGAR_POINTS[v], max: 2 }],
    }),
    summarize: (v) => `Blood sugar: ${labelOf(BLOOD_SUGAR, v).toLowerCase()}`,
  }),
  define({
    key: 'readiness',
    source: 'call',
    section: 'lifestyle',
    position: 12,
    type: 'scale',
    prompt: 'How ready are you to make changes, from 1 to 5?',
    options: [...READINESS],
    schema: scaleSchema,
    summarize: (v) => `Readiness: ${v} of 5 (${labelOf(READINESS, String(v)).toLowerCase()})`,
  }),
];

export const QUESTIONS_BY_KEY = new Map(QUESTIONS.map((q) => [q.key, q]));
export const ONLINE_QUESTIONS = QUESTIONS.filter((q) => q.source === 'online');
export const CALL_QUESTIONS = QUESTIONS.filter((q) => q.source === 'call');

/** Points available across all 12 questions; checked by a test so the total stays 32. */
export const SCORED_MAX = 6 + 3 + 3 + 4 + 3 + 3 + 3 + 3 + 2 + 2;

/** What the frontend needs to draw a question (no functions, no schemas). */
export const publicQuestion = (q: Question) => ({
  key: q.key,
  source: q.source,
  section: q.section,
  position: q.position,
  type: q.type,
  prompt: q.prompt,
  help: q.help ?? null,
  options: q.options ?? [],
  fields: q.fields ?? null,
  allowPreferNotToSay: q.allowPreferNotToSay ?? false,
});
