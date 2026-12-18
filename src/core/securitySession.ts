import { loadEngagement, type Engagement } from "./engagement";

export interface SecuritySessionState {
  active: boolean;
  target?: string;
  engagementId?: string;
  activeSpec?: string;
  refusalMode?: boolean;
  model?: string;
  previousModel?: string;
}

type Listener = () => void;

let state: SecuritySessionState = { active: false };
const listeners = new Set<Listener>();

export function getSecuritySession(): SecuritySessionState {
  return state;
}

export function subscribeSecuritySession(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setSecuritySession(next: Partial<SecuritySessionState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function activateSecuritySession(engagement: Engagement): void {
  setSecuritySession({
    active: true,
    target: engagement.target,
    engagementId: engagement.id,
  });
}

export function beginSecuritySession(target?: string): void {
  setSecuritySession({ active: true, target, engagementId: undefined });
}

export function deactivateSecuritySession(): void {
  state = {
    active: false,
    target: undefined,
    engagementId: undefined,
    activeSpec: undefined,
    refusalMode: undefined,
  };
  for (const listener of listeners) listener();
}

/**
 * Resolve the engagement a tool may act on. While an attack session is active
 * it must match the session's armed engagement: a bare `/attack` (pending
 * scope) or a different engagement in the same workspace must never silently
 * adopt a leftover `.morpheus/engagement.json` from an old target. Outside an
 * active attack session (direct tool use in tests/scripts) the workspace
 * engagement is returned as before.
 */
export async function loadArmedEngagement(
  cwd: string
): Promise<{ engagement: Engagement | null; reason?: string }> {
  const session = getSecuritySession();
  const engagement = await loadEngagement(cwd);
  if (session.active) {
    if (!session.engagementId) {
      return { engagement: null, reason: "No engagement is armed for this attack session" };
    }
    if (!engagement || engagement.id !== session.engagementId) {
      return { engagement: null, reason: "The workspace engagement is not armed for this attack session" };
    }
    return { engagement };
  }
  return engagement ? { engagement } : { engagement: null, reason: "No engagement scope found" };
}
