/**
 * Events consultation publishes. Names end in a version so payloads can evolve.
 *   assessment.submitted   the online half was finished (dashboard, analytics)
 *   assessment.completed   Dr. Dieter finished it after the call: the full profile exists
 *   profile.email_requested  "Email my profile": comms sends the PDF
 */
export const ConsultationEvents = {
  assessmentSubmitted: 'consultation.assessment.submitted.v1',
  assessmentCompleted: 'consultation.assessment.completed.v1',
  profileEmailRequested: 'consultation.profile.email_requested.v1',
} as const;

export type ConsultationEventType = (typeof ConsultationEvents)[keyof typeof ConsultationEvents];
