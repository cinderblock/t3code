import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";

const TEXT =
  "The quick brown fox jumps over the lazy dog while the citation toolbar waits for a release.";

function mountViewport() {
  const viewport = document.createElement("div");
  viewport.style.cssText = "position:fixed;left:0;top:0;width:600px;height:400px";
  // The left margin leaves room to release a drag beside the text rather than on it.
  viewport.innerHTML = `<p data-assistant-citation-source="message" style="margin:40px 0 0 120px;width:220px;font:16px/20px monospace"></p>`;
  const text = document.createTextNode(TEXT);
  viewport.firstElementChild!.append(text);
  document.body.append(viewport);
  return {
    viewport,
    text,
    [Symbol.dispose]() {
      window.getSelection()?.removeAllRanges();
      viewport.remove();
    },
  };
}

function renderToolbar(viewport: HTMLElement) {
  return render(
    <AssistantSelectionToolbar
      viewport={viewport}
      threadRef={{ environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") }}
      onCite={() => true}
    />,
  );
}

async function dragSelect(text: Text, from: number, to: number, release: { x: number; y: number }) {
  text.parentElement!.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, button: 0 }),
  );
  window.getSelection()!.setBaseAndExtent(text, from, text, to);
  window.dispatchEvent(
    new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: release.x, clientY: release.y }),
  );
  const button = await vi.waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>("button[aria-label^='Cite']");
    expect(button).not.toBeNull();
    return button!;
  });
  // Its entrance animates transform, so measure where it settles.
  await Promise.all(button.getAnimations({ subtree: true }).map((animation) => animation.finished));
  return button.getBoundingClientRect();
}

function selectedLines(text: Text, start: number, end: number) {
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, end);
  const lines = Array.from(range.getClientRects());
  return { first: lines[0]!, last: lines.at(-1)! };
}

describe("AssistantSelectionToolbar placement", () => {
  // Releases beside the text are the common case for a right-to-left drag, which overshoots
  // the selection's start; a release on the text simply follows the pointer.
  it("anchors a right-to-left drag released beside the text under the selection's start", async () => {
    using mounted = mountViewport();
    await using _screen = await renderToolbar(mounted.viewport);
    const { first, last } = selectedLines(mounted.text, 4, 70);
    expect(last.bottom).toBeGreaterThan(first.bottom);

    const button = await dragSelect(mounted.text, 70, 4, {
      x: 20,
      y: first.top + first.height / 2,
    });

    expect(button.left).toBeCloseTo(first.left, 0);
    expect(button.top).toBeCloseTo(first.bottom + 4, 0);
  });

  it("anchors a left-to-right drag released beside the text after the selection's end", async () => {
    using mounted = mountViewport();
    await using _screen = await renderToolbar(mounted.viewport);
    const { last } = selectedLines(mounted.text, 4, 70);

    const button = await dragSelect(mounted.text, 4, 70, { x: 580, y: last.top + last.height / 2 });

    expect(button.left).toBeCloseTo(last.right, 0);
    expect(button.top).toBeCloseTo(last.bottom + 4, 0);
  });
});
