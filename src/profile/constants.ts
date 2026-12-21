export const PROFILE_DEFAULTS = {
  userProfileConfidenceDecayDays: 30,
  userProfileChangelogRetentionCount: 5,
  userProfileEmbeddingThresholdSameCat: 0.8,
  userProfileEmbeddingThresholdSameCatWeak: 0.5,
  userProfileEmbeddingThresholdCrossCat: 0.9,
  userProfileEmbeddingThresholdCrossCatWeak: 0.8,
  userProfileCentroidDriftThreshold: 0.65,
  userProfileEmbeddingMinDescriptionLength: 5,
  userProfileMinEvidenceForRetention: 3,
} as const;
