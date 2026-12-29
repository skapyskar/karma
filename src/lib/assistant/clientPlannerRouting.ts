/** The authenticated rollout flag selects the ordinary online interpretation
 * path, not the utterance's script, wording, or a guessed task domain. Reserved
 * local protocols and explicit UI selections stay in their existing path. */
export function shouldUseV2SemanticRouting(input: {
  onlineEnabled: boolean;
  v2PlannerEnabled: boolean | undefined;
  explicitLocalChoice?: boolean;
  explicitReviewedProtocol?: boolean;
}): boolean {
  return input.onlineEnabled && input.v2PlannerEnabled === true &&
    !input.explicitLocalChoice && !input.explicitReviewedProtocol;
}
