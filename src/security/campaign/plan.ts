import { stageDef, stageToolList } from "./stages";
import { formatCheckpointLine } from "./checkpoints";
import type { SecuritySnapshot } from "./snapshot";

/**
 * Operator-facing text views over a campaign snapshot: the full stage plan
 * (`/attack plan`) and the checkpoint timeline (`/checkpoints`). The HUD is a
 * compact summary of the same snapshot; both read recorded state, never guesses.
 */

const GLYPH: Record<string, string> = {
  done: "✓",
  running: "◌",
  blocked: "!",
  skipped: "-",
  todo: "○",
};

export function formatAttackPlan(snapshot: SecuritySnapshot): string {
  const def = stageDef(snapshot.stage);
  const lines: string[] = [];
  lines.push(`ATTACK PLAN · ${snapshot.target} · ledger rev ${snapshot.revision}`);
  lines.push(`STAGE ${snapshot.stageIndex + 1}/${snapshot.stageCount} · ${snapshot.stageName} · gate ${snapshot.gate.done}/${snapshot.gate.total}`);
  lines.push(`goal: ${def.goal}`);
  lines.push("");
  lines.push("CHECKLIST");
  for (const item of snapshot.checklist) {
    lines.push(`${GLYPH[item.state] ?? "○"} ${item.label}${item.reason ? ` — ${item.reason}` : ""}`);
  }
  lines.push("");
  lines.push(`NEEDS YOU (${snapshot.blockers.length})`);
  if (snapshot.blockers.length === 0) lines.push("none");
  for (const blocker of snapshot.blockers) {
    lines.push(`- ${blocker.id} [${blocker.class}${blocker.gatesStage ? ", gates stage" : ""}] ${blocker.summary}`);
    lines.push(`  wanted: ${blocker.wanted}`);
    if (blocker.alternative) lines.push(`  alternative: ${blocker.alternative}`);
  }
  lines.push("");
  lines.push("FINDINGS");
  lines.push(`${snapshot.findings.confirmed} confirmed · ${snapshot.findings.candidates} candidate · cases ${snapshot.cases.total} (${snapshot.cases.running} running)`);
  if (snapshot.nextSteps.length) {
    lines.push("");
    lines.push("NEXT");
    for (const step of snapshot.nextSteps.slice(0, 6)) lines.push(`- ${step}`);
  }
  if (snapshot.fingerprintFacts.length || snapshot.packs.length) {
    lines.push("");
    lines.push("STACK");
    if (snapshot.fingerprintFacts.length) {
      lines.push(snapshot.fingerprintFacts.slice(0, 8).map((fact) => `${fact.key}=${fact.value}`).join(" · "));
    }
    if (snapshot.packs.length) lines.push(`packs: ${snapshot.packs.join(", ")}`);
  }
  lines.push("");
  lines.push(`LEDGER  ${snapshot.ledger.label}`);
  lines.push("");
  lines.push("TOOLS THIS STAGE");
  lines.push(stageToolList(snapshot.stage).join(", "));
  return lines.join("\n");
}

export function formatCheckpointsView(snapshot: SecuritySnapshot, limit: number = 60): string {
  const checkpoints = snapshot.checkpoints.slice(-limit);
  const lines = [`CHECKPOINTS · ${snapshot.target} · ${checkpoints.length} shown`];
  if (checkpoints.length === 0) {
    lines.push("No checkpoints recorded yet. Every security_state write appends one.");
  } else {
    for (const checkpoint of checkpoints) lines.push(formatCheckpointLine(checkpoint));
  }
  lines.push(`LEDGER  ${snapshot.ledger.label}`);
  return lines.join("\n");
}
