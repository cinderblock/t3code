import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadBlockUntil } from "@t3tools/contracts/orchestrationV2";
import { T, useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";

import {
  canWaitUntilThreadFinishes,
  validBlockUntils,
  wouldBlockCreateCycle,
} from "~/lib/threadBlock";
import { cn } from "~/lib/utils";
import {
  readEnvironmentContinuesBlocked,
  readThreadShell,
  useQuietThreadShells,
  useThreadShell,
} from "../state/entities";
import { useLinkedEnvironments } from "../state/peerLinks";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Switch } from "./ui/switch";
import { Toggle, ToggleGroup } from "./ui/toggle-group";

type BlockChoice = {
  readonly blocker: ScopedThreadRef;
  readonly until: ThreadBlockUntil;
  readonly continueWhenDone: boolean;
};
type BlockTarget = { readonly environmentId: string; readonly threadId: string };
type Request = { readonly target: BlockTarget; readonly resolve: (c: BlockChoice | null) => void };
const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

export function requestThreadBlock(target: BlockTarget): Promise<BlockChoice | null> {
  useRequest.getState().request?.resolve(null);
  return new Promise((resolve) => useRequest.setState({ request: { target, resolve } }));
}

function finish(choice: BlockChoice | null) {
  const request = useRequest.getState().request;
  useRequest.setState({ request: null });
  request?.resolve(choice);
}

/**
 * Threads a thread can wait on, newest first: live ones in its environment, and in the
 * environments that one links to and this client also reaches.
 */
function useAwaitableThreads(target: BlockTarget, query: string, excludeCycles = false) {
  const needle = query.trim().toLowerCase();
  const shells = useQuietThreadShells();
  const linked = useLinkedEnvironments(EnvironmentId.make(target.environmentId));
  const byId = excludeCycles
    ? new Map(
        shells
          .filter((thread) => thread.environmentId === target.environmentId)
          .map((thread) => [thread.id, thread]),
      )
    : null;
  const waitsBack = (thread: (typeof shells)[number]) =>
    thread.environmentId === target.environmentId
      ? byId !== null &&
        wouldBlockCreateCycle(ThreadId.make(target.threadId), thread, (id) => byId.get(id) ?? null)
      : // Across machines only the hop straight back is known here, as the server checks it.
        excludeCycles &&
        thread.blockedOn?.threadId === target.threadId &&
        thread.blockedOn.environmentId === target.environmentId;
  return shells
    .filter(
      (thread) =>
        (thread.environmentId === target.environmentId || linked.has(thread.environmentId)) &&
        !(thread.environmentId === target.environmentId && thread.id === target.threadId) &&
        thread.archivedAt === null &&
        thread.settledOverride !== "settled" &&
        !waitsBack(thread) &&
        (needle === "" || thread.title.toLowerCase().includes(needle)),
    )
    .toSorted((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
    .map((thread) => ({
      thread,
      machine:
        thread.environmentId === target.environmentId
          ? null
          : (linked.get(thread.environmentId) ?? null),
    }));
}

/** Search and pick one thread; shared by this dialog and the send-later trigger form. */
export function AwaitedThreadPicker(props: {
  readonly target: BlockTarget;
  readonly value: ScopedThreadRef | null;
  readonly onChange: (thread: ScopedThreadRef) => void;
  readonly excludeCycles?: boolean;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const threads = useAwaitableThreads(props.target, query, props.excludeCycles);
  return (
    <div className="flex min-h-0 flex-col gap-1.5">
      <Input
        size="sm"
        placeholder={gt`Search threads`}
        aria-label={gt`Search threads`}
        value={query}
        onValueChange={setQuery}
      />
      <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto" role="listbox">
        {threads.length === 0 ? (
          <p className="px-2 py-1.5 text-muted-foreground text-xs">
            <T>No matching threads.</T>
          </p>
        ) : null}
        {threads.map(({ thread, machine }) => {
          const ref = scopeThreadRef(thread.environmentId, thread.id);
          const selected =
            props.value !== null && scopedThreadKey(props.value) === scopedThreadKey(ref);
          return (
            <button
              key={scopedThreadKey(ref)}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => props.onChange(ref)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-foreground",
                selected ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{thread.title}</span>
              {machine === null ? null : (
                <span className="max-w-24 shrink-0 truncate text-muted-foreground">{machine}</span>
              )}
              <CheckIcon
                aria-hidden
                className={cn("size-3.5 shrink-0", !selected && "invisible")}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function AwaitedUntilToggle(props: {
  readonly value: ThreadBlockUntil;
  readonly onChange: (until: ThreadBlockUntil) => void;
  readonly finishedDisabled?: boolean;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Wait until`}
      className="w-full *:flex-1"
      value={[props.value]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "finished" || value === "settled") props.onChange(value);
      }}
    >
      <Toggle value="finished" disabled={props.finishedDisabled === true}>
        <T>It finishes</T>
      </Toggle>
      <Toggle value="settled">
        <T>It settles</T>
      </Toggle>
    </ToggleGroup>
  );
}

export function BlockThreadDialogHost() {
  const request = useRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- settles the pending caller promise, held outside React, when the host unmounts
  useEffect(() => () => finish(null), []);
  return request ? <BlockThreadDialog target={request.target} /> : null;
}

function BlockThreadDialog(props: { readonly target: BlockTarget }) {
  const gt = useGT();
  const [blocker, setBlocker] = useState<ScopedThreadRef | null>(null);
  const [until, setUntil] = useState<ThreadBlockUntil>("finished");
  const [continueWhenDone, setContinueWhenDone] = useState(true);
  const offersContinue = readEnvironmentContinuesBlocked(
    EnvironmentId.make(props.target.environmentId),
  );
  const selectedBlocker = useThreadShell(blocker);
  const finishedDisabled = selectedBlocker !== null && !canWaitUntilThreadFinishes(selectedBlocker);
  const effectiveUntil: ThreadBlockUntil = finishedDisabled ? "settled" : until;
  const selectBlocker = (ref: ScopedThreadRef) => {
    setBlocker(ref);
    const shell = readThreadShell(ref);
    if (shell !== null) {
      const { defaultUntil } = validBlockUntils(shell, new Date().toISOString());
      if (defaultUntil !== null) setUntil(defaultUntil);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish(null);
      }}
    >
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>Blocked on a thread</T>
          </DialogTitle>
          <DialogDescription>
            <T>This thread returns to your inbox when the other one is done, or if it fails.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <AwaitedThreadPicker
              target={props.target}
              value={blocker}
              onChange={selectBlocker}
              excludeCycles
            />
            <AwaitedUntilToggle
              value={effectiveUntil}
              onChange={setUntil}
              finishedDisabled={finishedDisabled}
            />
            {offersContinue ? (
              <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
                <T>Then tell the agent to continue</T>
                <Switch
                  size="sm"
                  checked={continueWhenDone}
                  onCheckedChange={setContinueWhenDone}
                />
              </label>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => finish(null)}>
            <T>Cancel</T>
          </Button>
          <Button
            disabled={blocker === null}
            onClick={() => {
              if (blocker !== null) finish({ blocker, until: effectiveUntil, continueWhenDone });
            }}
          >
            {gt({ context: "verb, block this thread on another" })`Block`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
