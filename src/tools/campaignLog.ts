import type { ToolDefinition } from "../core/types";
import { loadArmedEngagement } from "../core/securitySession";
import { readCampaignLog } from "../security/campaign/log";
import { deriveCheckpoints, formatCheckpointTimeline } from "../security/campaign/checkpoints";
import { CAMPAIGN_EVENT_KINDS, STAGE_IDS, isStageId, type CampaignEventKind } from "../security/campaign/types";

/**
 * Recall tool for the durable campaign log. The prompt only carries the
 * compact digest; when the model needs detail the digest dropped (an exact
 * asset count, a case's earlier observation, when a blocker was raised), it
 * reads the timeline here instead of relying on the context window.
 */

export function createCampaignLogTool(): ToolDefinition {
  return {
    name: "campaign_log",
    description:
      "Read the durable campaign event log (checkpoints) for the current engagement: stage transitions, assets/surface/fingerprint facts, hypotheses, case and finding changes, blockers, substitutions. Use to recall details the compact campaign digest omits; the log survives compaction. Filter by stage, kind or since.",
    parallelSafe: true,
    parameters: {
      type: "object",
      properties: {
        stage: { type: "string", description: "Only events recorded in this stage.", enum: [...STAGE_IDS] },
        kind: { type: "string", description: "Only events of this kind.", enum: [...CAMPAIGN_EVENT_KINDS] },
        since: { type: "number", description: "Only events at or after this epoch-ms timestamp." },
        limit: { type: "number", description: "Most recent matching events to return (default 30, max 200)." },
        raw: {
          type: "boolean",
          description: "Include bookkeeping events (ledger writes, evidence adds) instead of only operator-visible checkpoints.",
        },
      },
    },
    execute: async (args, cwd = process.cwd()) => {
      try {
        const armed = await loadArmedEngagement(cwd);
        const engagement = armed.engagement;
        if (!engagement) {
          return `Error: ${armed.reason}. Arm an engagement for this session before reading the campaign log.`;
        }
        let stage: typeof STAGE_IDS[number] | undefined;
        if (args.stage !== undefined && args.stage !== null && String(args.stage).trim() !== "") {
          const raw = String(args.stage).trim().toLowerCase();
          if (!isStageId(raw)) return `Error: stage must be one of: ${STAGE_IDS.join(", ")}.`;
          stage = raw;
        }
        let kind: CampaignEventKind | undefined;
        if (args.kind !== undefined && args.kind !== null && String(args.kind).trim() !== "") {
          const raw = String(args.kind).trim();
          if (!(CAMPAIGN_EVENT_KINDS as readonly string[]).includes(raw)) {
            return `Error: kind must be one of: ${CAMPAIGN_EVENT_KINDS.join(", ")}.`;
          }
          kind = raw as CampaignEventKind;
        }
        const since = typeof args.since === "number" && Number.isFinite(args.since) ? args.since : undefined;
        const requestedLimit = Number(args.limit);
        const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.min(200, Math.trunc(requestedLimit)) : 30;
        const raw = args.raw === true;
        const events = await readCampaignLog(cwd, engagement.id, { stage, kind, since });
        const checkpoints = deriveCheckpoints(events, limit, raw);
        if (checkpoints.length === 0) {
          return `Campaign log for ${engagement.target}: no matching events yet${stage ? ` in stage ${stage}` : ""}${kind ? ` of kind ${kind}` : ""}.`;
        }
        return [
          `Campaign log for ${engagement.target} · showing ${checkpoints.length} of ${events.length} matching events${raw ? " (raw)" : ""}:`,
          formatCheckpointTimeline(checkpoints),
        ].join("\n");
      } catch (error) {
        return `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };
}
