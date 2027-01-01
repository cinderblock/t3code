// Not in composerSend.logic: the draft store imports that file, and ChatView.logic reaches back to
// the connection runtime, which would close an import cycle.
import { parseCodexFeedbackCommand } from "@t3tools/client-runtime/state/threads";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { isUsageLimitsCommand } from "@t3tools/shared/usageLimits";

import type { TerminalContextDraft } from "../../lib/terminalContext";
import { deriveComposerSendState } from "../ChatView.logic";

type ComposerLocalCommand =
  | { readonly kind: "usage-limits" }
  | { readonly kind: "codex-feedback"; readonly feedback: { readonly reason?: string } };

/** The command the composer runs itself for this draft, or null for a prompt the provider gets. */
export function composerLocalCommand(input: {
  readonly prompt: string;
  readonly images: ReadonlyArray<unknown>;
  readonly files: ReadonlyArray<unknown>;
  readonly terminalContexts: ReadonlyArray<TerminalContextDraft>;
  readonly previewAnnotations: ReadonlyArray<unknown>;
  readonly reviewComments: ReadonlyArray<unknown>;
  readonly threadContexts: ReadonlyArray<unknown>;
  readonly selectedProvider: ProviderDriverKind;
  readonly usageLimitsOffered: boolean;
}): ComposerLocalCommand | null {
  const { trimmedPrompt, sendableTerminalContexts } = deriveComposerSendState({
    prompt: input.prompt,
    imageCount: 0,
    terminalContexts: input.terminalContexts,
  });
  if (
    input.images.length > 0 ||
    input.files.length > 0 ||
    sendableTerminalContexts.length > 0 ||
    input.previewAnnotations.length > 0 ||
    input.reviewComments.length > 0 ||
    input.threadContexts.length > 0
  ) {
    return null;
  }
  if (input.usageLimitsOffered && isUsageLimitsCommand(trimmedPrompt)) {
    return { kind: "usage-limits" };
  }
  const feedback =
    input.selectedProvider === "codex" ? parseCodexFeedbackCommand(trimmedPrompt) : null;
  return feedback ? { kind: "codex-feedback", feedback } : null;
}
