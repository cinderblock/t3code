import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_RUNTIME_MODE } from "@t3tools/contracts/providerPolicy";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { act, render } from "../../../test/render";
import { ChatComposer, type ChatComposerHandle, type ChatComposerProps } from "./ChatComposer";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("thread");
const draftId = DraftId.make("draft");
const noop = () => {};

function composerProps(): ChatComposerProps {
  return {
    embedded: false,
    onPromptEdit: noop,
    scriptKeybindings: [],
    threadOwesWork: () => false,
    composerDraftTarget: draftId,
    environmentId,
    canOperateThread: true,
    attachmentUploadsCapabilityKnown: true,
    supportsAttachmentUploads: true,
    indirectUploadRoute: null,
    supportsQuestionAttachments: false,
    maxFileAttachmentBytes: 10 * 1024 * 1024,
    routeKind: "draft",
    routeThreadRef: { environmentId, threadId },
    draftId,
    multipleModelSelections: null,
    supportsMultipleModels: false,
    onMultipleModelSelectionsChange: noop,
    activeThreadId: threadId,
    activeThreadRuns: [],
    canSteer: false,
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    }),
    activeThread: undefined,
    readPromptHistory: () => ({ entries: [], earlier: null }),
    // An existing thread: only a brand-new one keeps the phone composer expanded.
    forceExpandedOnMobile: false,
    projectSelectionRequired: false,
    phase: "ready",
    canInterrupt: false,
    isSendBusy: false,
    canResume: false,
    sendDisabledReason: null,
    isPreparingWorktree: false,
    bannerItems: [],
    resumeCompactionTokens: null,
    keepFullHistory: false,
    onToggleKeepFullHistory: noop,
    environmentUnavailable: null,
    activePendingApproval: null,
    pendingApprovals: [],
    onHeldRequestIdsChange: noop,
    pendingUserInputs: [],
    activePendingIsResponding: false,
    respondingRequestIds: [],
    runtimeMode: DEFAULT_RUNTIME_MODE,
    lockedProvider: null,
    providerStatuses: [],
    providerCatalogKnown: true,
    activeProjectDefaultModelSelection: null,
    activeThreadModelSelection: null,
    activeProjectId: null,
    compactThreadUnavailable: true,
    compactDisabled: true,
    resolvedTheme: "light",
    settings: DEFAULT_UNIFIED_SETTINGS,
    keybindings: [],
    terminalOpen: false,
    gitCwd: null,
    pullRequestProjectId: null,
    pullRequestRepository: null,
    threadPullRequests: undefined,
    onComposerOverlayHeightChange: noop,
    permissionsShownInStrip: false,
    promptRef: { current: "" },
    composerImagesRef: { current: [] },
    composerFilesRef: { current: [] },
    composerTerminalContextsRef: { current: [] },
    composerRef: createRef<ChatComposerHandle>(),
    onPageScrollKeyDown: () => false,
    onPageScrollKeyUp: noop,
    onPageScrollRelease: noop,
    editingQueuedAttachments: null,
    onRemoveEditingQueuedAttachment: noop,
    onCompactContext: noop,
    onSend: noop,
    onQueueDraft: noop,
    onSteerNextQueuedMessage: () => false,
    onResume: noop,
    onInterrupt: noop,
    onSelectActivePendingUserInputOption: () => false,
    onAdvanceActivePendingUserInput: noop,
    onDismissActivePendingUserInput: noop,
    onPreviousActivePendingUserInputQuestion: noop,
    onChangeActivePendingUserInputCustomAnswer: noop,
    onProviderModelSelect: noop,
    onOpenProviderSetup: noop,
    getModelDisabledReason: () => null,
    handleRuntimeModeChange: noop,
    focusComposer: noop,
    scheduleComposerFocus: noop,
    setThreadError: noop,
    onExpandImage: noop,
    onFileOpen: noop,
  };
}

it("keeps a file picked on a phone after the picker collapses the composer", async () => {
  await page.viewport(390, 844);
  using _draft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(draftId),
  };
  await using screen = await render(<ChatComposer {...composerProps()} />);

  // Tapping the editor expands the phone composer and shows the attach button.
  await userEvent.click(screen.getByRole("textbox"));
  await expect.element(screen.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = screen.container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("The composer has no file input.");
  // Stubbed so no real picker opens; the paperclip must open this input.
  const openPicker = vi.spyOn(input, "click").mockImplementation(() => {});
  await userEvent.click(screen.getByRole("button", { name: "Attach files" }));
  expect(openPicker).toHaveBeenCalledOnce();

  // Opening the OS picker blurs the editor, so the composer collapses while it is open.
  await act(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect
    .element(screen.getByRole("button", { name: "Attach files" }))
    .not.toBeInTheDocument();

  // When the picker returns, the browser fires change on the input it opened from,
  // whether or not that input is still mounted.
  const picked = new DataTransfer();
  picked.items.add(new File(["hello"], "notes.txt", { type: "text/plain" }));
  input.files = picked.files;
  await act(() => input.dispatchEvent(new Event("change", { bubbles: true })));

  await vi.waitFor(() => {
    expect(
      useComposerDraftStore
        .getState()
        .getComposerDraft(draftId)
        ?.files.map((file) => file.name),
    ).toEqual(["notes.txt"]);
  });
});
