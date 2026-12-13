import { EMOTION_FILTERS, EMOTION_SCORING_METHODS } from '@nagiyu/quick-clip-core';

export const VALID_EMOTION_FILTERS: ReadonlySet<string> = new Set<string>(EMOTION_FILTERS);

export const VALID_EMOTION_SCORING_METHODS: ReadonlySet<string> = new Set<string>(
  EMOTION_SCORING_METHODS
);
