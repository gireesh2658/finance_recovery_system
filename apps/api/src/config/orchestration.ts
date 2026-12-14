export const ORCHESTRATION_CONFIG = {
  /**
   * The maximum number of autonomous reassessment cycles allowed.
   * A cycle is successfully claimed when an action fails and the system 
   * returns to reasoning via REASSESSMENT_PENDING -> DIAGNOSING.
   * 0 = initial diagnosis, 1 = first reassessment, etc.
   */
  MAX_REASSESSMENTS: 3
} as const;

if (ORCHESTRATION_CONFIG.MAX_REASSESSMENTS < 0 || !Number.isInteger(ORCHESTRATION_CONFIG.MAX_REASSESSMENTS)) {
  throw new Error('MAX_REASSESSMENTS must be a non-negative integer');
}
