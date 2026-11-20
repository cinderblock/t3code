import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  seedUserInputDraftAnswers,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import {
  childThreadApprovalsAtom,
  environmentThreadDetails,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Textarea } from "../ui/textarea";
import type { NowEntry } from "./nowSummary.logic";

function NowQuestion(props: {
  readonly threadRef: ScopedThreadRef;
  readonly request: ThreadPendingUserInput;
}) {
  const { threadRef, request } = props;
  const gt = useGT();
  const canRespond = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, { reportFailure: false });
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Suggested answers show until the user changes them, as in the thread.
  const answersDraft = seedUserInputDraftAnswers(request.questions, drafts);
  const answers = buildPendingUserInputAnswers(request.questions, answersDraft);
  const live = request.responseCapability !== "not_resumable";
  const disabled = !canRespond || !live || responding;

  const run = async (
    send: () => Promise<AtomCommandResult<unknown, unknown>>,
    fallback: string,
  ): Promise<void> => {
    setResponding(true);
    setError(null);
    const result = await send();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : fallback);
    }
    setResponding(false);
  };

  return (
    <section aria-label={gt("Question from the agent")} className="flex flex-col gap-3 text-sm">
      {request.questions.map((question) => {
        const draft = answersDraft[question.id];
        return (
          <fieldset key={question.id} className="flex min-w-0 flex-col gap-1.5">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">
              {question.header}
            </legend>
            <p className="whitespace-pre-wrap break-words">{question.question}</p>
            {question.options.map((option) => {
              const value = option.value ?? option.label;
              const selected = isPendingUserInputOptionSelected(question, draft, value);
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() =>
                    setDrafts((current) => ({
                      ...current,
                      [question.id]: togglePendingUserInputOptionSelection(
                        question,
                        answersDraft[question.id],
                        value,
                      ),
                    }))
                  }
                  className={cn(
                    "flex min-h-11 w-full items-start gap-2.5 rounded-md border px-3 py-2 text-left disabled:opacity-50",
                    selected ? "border-primary bg-primary/5" : "border-border hover:bg-accent/50",
                  )}
                >
                  <span className="flex h-5 shrink-0 items-center">
                    <CheckboxMark checked={selected} />
                  </span>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium">{option.label}</span>
                    {option.description && option.description !== option.label ? (
                      <span className="text-xs text-muted-foreground">{option.description}</span>
                    ) : null}
                  </span>
                </button>
              );
            })}
            {question.allowCustomAnswer === false ? null : (
              <Textarea
                aria-label={gt("Your answer to {header}", { header: question.header })}
                placeholder={
                  question.options.length > 0 ? gt("Or type an answer") : gt("Your answer")
                }
                disabled={disabled}
                value={draft?.customAnswer ?? ""}
                onChange={(event) =>
                  setDrafts((current) => ({
                    ...current,
                    [question.id]: setPendingUserInputCustomAnswer(
                      question,
                      answersDraft[question.id],
                      event.target.value,
                    ),
                  }))
                }
              />
            )}
          </fieldset>
        );
      })}
      {live ? null : (
        <p className="text-xs text-warning">
          <T>The agent can no longer take an answer here. Open the thread to continue.</T>
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {request.dismissible ? (
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() =>
              void run(
                () =>
                  dismiss({
                    environmentId: threadRef.environmentId,
                    input: { threadId: threadRef.threadId, requestId: request.requestId },
                  }),
                gt("Failed to dismiss the question."),
              )
            }
          >
            <T>Dismiss</T>
          </Button>
        ) : null}
        <Button
          disabled={disabled || answers === null}
          onClick={() => {
            if (answers === null) return;
            void run(
              () =>
                respond({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId, requestId: request.requestId, answers },
                }),
              gt("Failed to submit the answer."),
            );
          }}
        >
          <T>Send answer</T>
        </Button>
      </div>
      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/**
 * The thread's own approvals and questions, answerable in place. Mounted only for threads
 * waiting on the user, so other threads open no detail stream.
 */
export function NowThreadRequests({ entry }: { readonly entry: NowEntry }) {
  const gt = useGT();
  const threadRef = scopeThreadRef(entry.thread.environmentId, entry.thread.id);
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const childApprovals = useAtomValue(
    childThreadApprovalsAtom(entry.thread.pendingSubagentRequest === "approval" ? threadRef : null),
  );
  if (pending === null && childApprovals.length === 0) {
    return (
      <p className="px-3 pb-3 text-xs text-muted-foreground">
        <T>Loading the request…</T>
      </p>
    );
  }
  const approvals = pending?.approvals ?? [];
  const question = pending?.userInputs[0] ?? null;
  if (approvals.length === 0 && childApprovals.length === 0 && question === null) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-border p-3">
      {approvals.map((approval) => (
        <ChildApproval
          key={approval.requestId}
          heading={gt("Approval needed")}
          entry={{ thread: threadRef, title: entry.thread.title, approval }}
        />
      ))}
      {childApprovals.map((child) => (
        <ChildApproval key={`${child.thread.threadId}:${child.approval.requestId}`} entry={child} />
      ))}
      {question !== null ? (
        <NowQuestion key={question.requestId} threadRef={threadRef} request={question} />
      ) : null}
    </div>
  );
}
