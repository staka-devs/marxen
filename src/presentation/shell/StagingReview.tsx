import ReviewPanel from "../review-panel";
import type { AiStaging } from "./hooks/useAiStaging";

/** Staged AI changes waiting for the user's decision, with their document labels. */
interface StagingReviewProps {
  staging: AiStaging;
  /** Visible filenames keyed by document ID. */
  labels: Record<string, string>;
}

/** Review of an AI proposal: diffs, imports, and approve or reject. */
export function StagingReview({ staging, labels }: StagingReviewProps) {
  return (
    <ReviewPanel
      documentLabels={labels}
      copyId={staging.staging?.copyId ?? null}
      diffs={staging.diffs}
      newFiles={staging.newFiles}
      importOutcomes={staging.importOutcomes}
      applied={staging.applied}
      outcomes={staging.outcomes}
      busy={staging.reviewBusy || staging.agentBusy || staging.inlineBusy}
      message={staging.reviewMessage}
      status={staging.reviewStatus}
      proposalText={staging.aiProposal?.proposal.text ?? null}
      onStageProposal={staging.aiProposal && staging.aiProposal.mode !== "ask" && staging.staging && staging.reviewMessage ? () => void staging.stageStoredProposal() : null}
      onApprove={() => void staging.approveStaging()}
      onReject={() => void staging.rejectStaging()}
      onRetryImports={staging.importOutcomes.some((item) => !item.ok) ? () => void staging.retryImports() : null}
    />
  );
}
