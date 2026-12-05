/**
 * A dependency the service needs before it can take traffic (database, Redis, broker).
 * Each service registers one per dependency; readiness fails if any check fails.
 */
export interface DependencyCheck {
  /** Short name shown in the readiness response, e.g. "postgres". */
  name: string;
  /** Resolve when healthy; reject (or throw) with a reason when not. Keep it under 1 s. */
  check(): Promise<void>;
}

export const DEPENDENCY_CHECKS = Symbol('RYH_DEPENDENCY_CHECKS');
