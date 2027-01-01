import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";
import type { ComposerThreadDraftState } from "../../composerDraftStore";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import {
  composerDraftContentChanged,
  environmentsReadingEveryThread,
  multipleModelSendBlock,
} from "./composerSend.logic";
import { composerLocalCommand } from "./composerLocalCommand";

const local = EnvironmentId.make("local");
const localThread = threadContextRecord(scopeThreadRef(local, ThreadId.make("a")), "Local");

it("detects draft edits during upload preparation without treating upload metadata as an edit", () => {
  const image = {
    type: "image" as const,
    id: "image",
    name: "a.png",
    mimeType: "image/png",
    sizeBytes: 1,
    previewUrl: "blob:image",
    file: new File(["before"], "a.png", { type: "image/png" }),
  };
  const draft: ComposerThreadDraftState = {
    prompt: "before",
    images: [image],
    files: [
      {
        type: "file",
        id: "file",
        name: "a.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        file: null,
      },
    ],
    nonPersistedImageIds: [],
    persistedAttachments: [],
    terminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
    modelSelectionByProvider: {},
    activeProvider: null,
    runtimeMode: null,
    interactionMode: null,
  };
  expect(
    composerDraftContentChanged(draft, {
      ...draft,
      files: [{ ...draft.files[0]!, uploadedAttachmentId: "upload", uploadEnvironmentId: local }],
    }),
  ).toBe(false);
  expect(composerDraftContentChanged(draft, { ...draft, prompt: "after" })).toBe(true);
  expect(composerDraftContentChanged(draft, { ...draft, files: [] })).toBe(true);
  expect(composerDraftContentChanged(draft, { ...draft, threadContexts: [localThread] })).toBe(
    true,
  );
  expect(composerDraftContentChanged(draft, { ...draft, images: [{ ...image }] })).toBe(false);
  expect(
    composerDraftContentChanged(draft, {
      ...draft,
      images: [{ ...image, file: new File(["after"], "a.png", { type: "image/png" }) }],
    }),
  ).toBe(true);
});

describe("composerLocalCommand", () => {
  const draft = (prompt: string) => ({
    prompt,
    images: [],
    files: [],
    terminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    selectedProvider: ProviderDriverKind.make("codex"),
    usageLimitsOffered: true,
  });

  it("finds the commands a send handles without starting a turn", () => {
    expect(composerLocalCommand(draft("/feedback the diff is wrong"))).toEqual({
      kind: "codex-feedback",
      feedback: { reason: "the diff is wrong" },
    });
    expect(composerLocalCommand(draft("/usage-limits"))).toEqual({ kind: "usage-limits" });
  });

  it("leaves commands the provider runs as prompts", () => {
    for (const prompt of ["/compact", "/compact keep the API notes", "/review", "/plan"]) {
      expect(composerLocalCommand(draft(prompt))).toBeNull();
    }
  });

  it("leaves a command to the provider where the composer doesn't handle it", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    expect(composerLocalCommand({ ...draft("/feedback"), selectedProvider: claude })).toBeNull();
    expect(
      composerLocalCommand({ ...draft("/usage-limits"), usageLimitsOffered: false }),
    ).toBeNull();
  });

  it("treats a command sent with anything else as a prompt", () => {
    expect(
      composerLocalCommand({ ...draft("/usage-limits"), threadContexts: [localThread] }),
    ).toBeNull();
    expect(
      composerLocalCommand({
        ...draft("/feedback"),
        terminalContexts: [
          {
            id: "live",
            threadId: ThreadId.make("a"),
            terminalId: "default",
            terminalLabel: "Terminal 1",
            lineStart: 1,
            lineEnd: 1,
            createdAt: "2026-10-30T18:00:00.000Z",
            text: "output",
          },
        ],
      }),
    ).toBeNull();
  });

  it("ignores an expired terminal context, which a send drops", () => {
    expect(
      composerLocalCommand({
        ...draft("/usage-limits"),
        terminalContexts: [
          {
            id: "expired",
            threadId: ThreadId.make("a"),
            terminalId: "default",
            terminalLabel: "Terminal 1",
            lineStart: 1,
            lineEnd: 1,
            createdAt: "2026-10-30T18:00:00.000Z",
            text: "",
          },
        ],
      }),
    ).toEqual({ kind: "usage-limits" });
  });
});

describe("multipleModelSendBlock", () => {
  const ready = {
    selectionCount: 2,
    serverSupportsWorktreeBootstrap: true,
    isLocalDraftThread: true,
    isGitRepo: true,
    branch: "main",
  };

  it("lets a new Git draft with a branch and models start", () => {
    expect(multipleModelSendBlock(ready)).toBeNull();
  });

  it("asks for a server update before checking the draft", () => {
    expect(
      multipleModelSendBlock({
        ...ready,
        serverSupportsWorktreeBootstrap: false,
        isGitRepo: false,
      }),
    ).toBe("server-outdated");
  });

  it.each([
    { isLocalDraftThread: false },
    { isGitRepo: false },
    { branch: null },
    { selectionCount: 0 },
  ])("needs a new Git thread with a branch and models (%o)", (override) => {
    expect(multipleModelSendBlock({ ...ready, ...override })).toBe("needs-new-git-thread");
  });
});

describe("environmentsReadingEveryThread", () => {
  const remote = EnvironmentId.make("remote");
  const remoteThread = threadContextRecord(scopeThreadRef(remote, ThreadId.make("b")), "Remote");
  const readers = (
    threadContexts: ReadonlyArray<typeof localThread>,
    draftEnvironmentId: EnvironmentId,
    linked: ReadonlyArray<EnvironmentId>,
  ) =>
    environmentsReadingEveryThread({
      threadContexts,
      candidateEnvironmentIds: [local, remote],
      draftEnvironmentId,
      linkedEnvironments: new Map(linked.map((id) => [id, id])),
    });

  it("keeps only a machine holding every thread, even when the draft's machine links to it", () => {
    expect(readers([remoteThread], local, [remote])).toEqual([remote]);
  });

  it("counts the draft's machine through its links when the threads are split", () => {
    expect(readers([localThread, remoteThread], local, [remote])).toEqual([local]);
    expect(readers([localThread, remoteThread], local, [])).toEqual([]);
    expect(readers([localThread, remoteThread], remote, [])).toEqual([]);
  });
});
