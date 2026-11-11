import { useSyncExternalStore } from "react";

import { readQuitGuard, subscribeQuitGuard } from "../quitGuard";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

const resolve = (decision: "keep" | "quit") => {
  void window.desktopBridge?.resolveQuitConfirm(decision);
};

export function QuitConfirmDialog() {
  const { confirming, threads } = useSyncExternalStore(
    subscribeQuitGuard,
    readQuitGuard,
    readQuitGuard,
  );
  const count = threads.length;

  return (
    <AlertDialog
      open={confirming}
      onOpenChange={(open) => {
        if (!open) resolve("keep");
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {count === 1 ? "1 thread is still working" : `${count} threads are still working`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            Quitting now stops them. T3 Code quits on its own once they finish.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="max-h-60 list-disc space-y-1 overflow-y-auto ps-12 pe-6 pb-4 text-sm">
          {threads.map((thread) => (
            <li key={`${thread.environmentId}:${thread.threadId}`} className="break-words">
              {thread.title || "Untitled thread"}
              {thread.kind === "background" ? (
                <span className="text-muted-foreground"> (background task)</span>
              ) : null}
            </li>
          ))}
        </ul>
        <AlertDialogFooter>
          <Button variant="outline" autoFocus onClick={() => resolve("keep")}>
            Keep open
          </Button>
          <Button variant="destructive" onClick={() => resolve("quit")}>
            Quit anyway
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
