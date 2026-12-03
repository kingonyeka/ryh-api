import { buildProfile, LEVELS } from './profile';
import {
  ageOn,
  bmiOf,
  CALL_QUESTIONS,
  MAX_SCORE,
  ONLINE_QUESTIONS,
  QUESTIONS,
  SCORED_MAX,
  publicQuestion,
} from './question-bank';
import { TOLU_ANSWERS } from '../../test/helpers';

const rows = (answers: Record<string, unknown>) =>
  Object.entries(answers).map(([questionKey, value]) => ({
    questionKey,
    value,
    skipped: value === null,
  }));

const CALL_ANSWERS = {
  measurements: { waistCm: 108, goalWeightKg: 85, bloodPressure: '142/90' },
  energy_crashes: 4,
  lifestyle: { activity: 'low', sleepHours: 6, stress: 'high' },
  life_stage: 'perimenopause',
  blood_sugar_history: 'borderline',
  readiness: 4,
};

describe('the question bank', () => {
  it('has 6 online and 6 call questions, 12 positions, and adds up to 32', () => {
    expect(ONLINE_QUESTIONS).toHaveLength(6);
    expect(CALL_QUESTIONS).toHaveLength(6);
    expect(QUESTIONS.map((q) => q.position)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(SCORED_MAX).toBe(MAX_SCORE);
    expect(LEVELS[0].min).toBe(0);
    expect(LEVELS[LEVELS.length - 1]!.max).toBe(MAX_SCORE);
  });

  it('the highest answers reach exactly 32', () => {
    const worst = buildProfile(
      rows({
        main_goal: 'lose_weight',
        body: { heightCm: 160, weightKg: 120, dateOfBirth: '1960-01-01' },
        tried_before: ['calorie_counting', 'keto_low_carb', 'gym_trainer', 'supplements'],
        high_blood_pressure: { answer: 'yes' },
        late_eating: 5,
        emotional_eating: 'most_days',
        measurements: { waistCm: 120 },
        energy_crashes: 5,
        lifestyle: { activity: 'low', sleepHours: 5, stress: 'high' },
        life_stage: 'menopause',
        blood_sugar_history: 'diabetes',
        readiness: 5,
      }),
    );
    expect(worst.score).toBe(32);
    expect(worst.level.key).toBe('high');
    expect(worst.drivers.every((d) => d.score === 5)).toBe(true);
    expect(worst.stage).toBe('complete');
  });

  it('shows only what the frontend needs', () => {
    const q = publicQuestion(QUESTIONS[0]!);
    expect(q).not.toHaveProperty('schema');
    expect(q).toMatchObject({ key: 'main_goal', type: 'single', options: expect.any(Array) });
  });

  it('works out BMI and age', () => {
    expect(bmiOf(170, 105)).toBe(36.3);
    expect(ageOn('1984-03-14', new Date('2026-03-13T00:00:00Z'))).toBe(41);
    expect(ageOn('1984-03-14', new Date('2026-03-14T00:00:00Z'))).toBe(42);
  });
});

describe('buildProfile', () => {
  it('scores the online half into a preliminary moderate profile', () => {
    const profile = buildProfile(rows(TOLU_ANSWERS));
    expect(profile).toMatchObject({
      stage: 'preliminary',
      answered: 6,
      total: 12,
      onlineAnswered: 6,
      score: 15,
      maxScore: 32,
      level: { key: 'moderate', title: 'Moderate metabolic-weight pattern' },
      primaryGoal: { key: 'lose_weight', label: 'Lose weight and keep it off' },
      readiness: null,
      flags: {
        highBloodPressure: true,
        onBloodPressureMedication: true,
        medicationName: 'Lisinopril, 10 mg once a day',
      },
      recommendation: { primary: { slug: 'fit-consultation', kind: 'consultation' } },
    });
    expect(profile.measurements).toMatchObject({ bmi: 36.3, heightCm: 170, weightKg: 105 });
    expect(profile.banners.map((b) => b.key)).toEqual(['keep_taking_medication']);
    // Nothing answered yet feeds these (they come from the call): null, not 0.
    const byKey = Object.fromEntries(profile.drivers.map((d) => [d.key, d]));
    expect(byKey.energy_crashes!.score).toBeNull();
    expect(byKey.belly_waist).toMatchObject({ score: 4, level: 'high' });
    expect(profile.standsOut.headline).toMatch(/^Your weight is driven by /);
    expect(profile.summary.map((s) => s.section)).toEqual([
      'goals_body',
      'history_health',
      'eating_habits',
    ]);
    expect(profile.summary[0]!.lines[1]).toBe('170 cm · 105 kg · BMI 36.3 · age 42');
  });

  it('with the call answers: complete, with readiness and every driver', () => {
    const profile = buildProfile(rows({ ...TOLU_ANSWERS, ...CALL_ANSWERS }));
    expect(profile.stage).toBe('complete');
    expect(profile.answered).toBe(12);
    expect(profile.readiness).toEqual({ score: 4, label: 'Ready to change' });
    expect(profile.drivers.every((d) => d.score !== null)).toBe(true);
    expect(profile.measurements).toMatchObject({ goalWeightKg: 85, waistToHeight: 0.64 });
    expect(profile.level.key).toBe('high');
    expect(profile.recommendation.primary.slug).toBe('strategy-consultation');
    expect(profile.recommendation.primary.reasons.join(' ')).toMatch(/ready to change/);
  });

  it('low scores recommend the course; skipped answers count for nothing', () => {
    const profile = buildProfile(
      rows({
        main_goal: 'more_energy',
        body: { heightCm: 175, weightKg: 70, dateOfBirth: '1996-05-01' },
        tried_before: ['nothing_yet'],
        high_blood_pressure: { answer: 'no' },
        late_eating: 1,
        emotional_eating: null,
      }),
    );
    expect(profile).toMatchObject({ score: 0, level: { key: 'low' }, answered: 5 });
    expect(profile.recommendation.primary.slug).toBe('complete-course');
    expect(profile.standsOut.headline).toMatch(/in good shape/);
    expect(profile.banners).toEqual([]);
  });

  it('a mild score still suggests the short call', () => {
    const profile = buildProfile(
      rows({
        body: { heightCm: 170, weightKg: 80, dateOfBirth: '1990-01-01' },
        tried_before: ['calorie_counting', 'keto_low_carb'],
        late_eating: 4,
        emotional_eating: 'often',
      }),
    );
    expect(profile.level.key).toBe('mild');
    expect(profile.recommendation.primary.slug).toBe('fit-consultation');
  });

  it('waist without a height uses the waist alone; the doctor can mark it complete', () => {
    const profile = buildProfile(rows({ measurements: { waistCm: 95 } }), {
      completedByDoctor: true,
    });
    expect(profile.score).toBe(2);
    expect(profile.stage).toBe('complete');
    expect(profile.summary[0]!.lines[0]).toBe('Waist 95 cm · blood pressure not measured yet');
  });
});
