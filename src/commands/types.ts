/*
 * Command handler interfaces and context contracts for modular slash commands.
 */

import type React from "react";
import type { Thread, FileEditRecord } from "../core/thread";
import type { ChatMessage, Finding, TokenUsage } from "../core/types";

export interface CommandContext {
  taskText: string;
  cwd?: string;
  baseURL: string;
  currentModel: string;
  recentResearchPrompt?: string;
  setCurrentModel: (model: string) => void;
  currentEffort?: string;
  setCurrentEffort?: (effort: string) => void;
  setIsModelSelectorOpen: (open: boolean) => void;
  setThreads: React.Dispatch<React.SetStateAction<Thread[]>>;
  setPromptHistory: React.Dispatch<React.SetStateAction<string[]>>;
  threadsCount: number;
  sessionId?: string;
  setSessionId?: (id: string) => void;
  sessionTitle?: string;
  setSessionTitle?: (title: string) => void;
  setHistory?: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setFindings?: React.Dispatch<React.SetStateAction<Finding[]>>;
  setFileEdits?: React.Dispatch<React.SetStateAction<FileEditRecord[]>>;
  usage?: TokenUsage;
  loadSessionById?: (id: string) => Promise<boolean>;
  resetSession?: () => void;
  openModal?: (modal: "model" | "session" | "settings" | "diff" | "neo" | "usage" | "programs" | "diagram" | "thinking") => void;
  closeModal?: () => void;
  abort?: () => void;
  getQueue?: () => string[];
  clearQueue?: () => void;
  isAgentRunning?: boolean;
  steer?: (instruction: string) => boolean;
  refusalMode?: boolean;
  setRefusalMode?: (enabled: boolean) => void;
  startTurn?: (prompt: string) => void;
  setTaskObjective?: (objective: string, nextSteps?: string[]) => void;
  autopilot?: {
    enabled: boolean;
    closedLidReady: boolean;
    permissionMode?: "guarded" | "fullAccess";
    setEnabled(enabled: boolean): Promise<void>;
    setup(): Promise<string>;
    uninstall(): Promise<string>;
    powerStatus(): Promise<string>;
    startGoal(goal: string): void;
  };
}

export interface CommandHandler {
  readonly name: string;
  readonly description: string;
  readonly aliases?: string[];

  matches(trimmed: string): boolean;
  execute(trimmed: string, ctx: CommandContext): Promise<boolean>;
}
