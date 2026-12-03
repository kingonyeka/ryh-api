/**
 * What can be booked. The price lives in commerce (the product with this slug); the length and
 * who sees them live here.
 */
export const VISIT_TYPES = {
  fit: {
    key: 'fit',
    name: 'Metabolic Reset Fit Consultation',
    shortName: 'Fit Consultation',
    minutes: 30,
    productSlug: 'fit-consultation',
    description: 'A short call to check whether the 12-week Reset fits you, and what to do first.',
  },
  strategy: {
    key: 'strategy',
    name: 'Weight & Metabolic Strategy Consultation',
    shortName: 'Strategy Consultation',
    minutes: 75,
    productSlug: 'strategy-consultation',
    description:
      'A full one-to-one review of your history, habits and health markers, with a written plan.',
  },
} as const;

export type VisitTypeKey = keyof typeof VISIT_TYPES;
export type VisitType = (typeof VISIT_TYPES)[VisitTypeKey];
export const VISIT_TYPE_KEYS = Object.keys(VISIT_TYPES) as [VisitTypeKey, ...VisitTypeKey[]];

export const visitTypeBySlug = (slug: string) =>
  Object.values(VISIT_TYPES).find((type) => type.productSlug === slug);
