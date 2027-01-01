import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { msg, useMessages } from "gt-react";
import { useEffect } from "react";

import { fetchSessionState, takePairedWithCredential } from "../../environments/primary/auth";
import {
  addPublicOrigin,
  enrollPasskey,
  isPasskeyCapablePage,
  isPasskeyPromptDismissed,
} from "../../environments/primary/passkeys";
import { toastManager } from "../ui/toast";

/**
 * Right after a browser pairs with a token on a domain it reached directly,
 * offers to save a passkey so the next visit needs no pairing link. Only
 * access managers can enroll; saving adds the origin if it is not configured.
 */
export function PasskeyEnrollmentOffer() {
  const m = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-shot post-pairing offer: reads the session from the server and shows a toast
  useEffect(() => {
    // Consumed once per page load, so a remount does not offer twice.
    if (!takePairedWithCredential() || !isPasskeyCapablePage()) return;

    void (async () => {
      const session = await fetchSessionState();
      const canManageAccess = session.scopes?.includes(AuthAccessWriteScope) === true;
      // A passkey outlives this session, so only access managers may save one.
      if (!canManageAccess) return;

      const host = window.location.host;
      const offerId = toastManager.add({
        type: "info",
        title: m(msg("Sign in with a passkey next time?")),
        description: m(
          msg`Save a passkey to sign in to ${{ host }} from any device that has it, with no pairing link.`,
        ),
        timeout: 0,
        actionProps: {
          children: m(msg("Save passkey")),
          onClick: () => {
            toastManager.close(offerId);
            void enrollPasskey({ addOrigin: addPublicOrigin }).then(
              (passkey) =>
                toastManager.add({
                  type: "success",
                  title: m(msg("Passkey saved")),
                  description: m(
                    msg`"${{ label: passkey.label }}" can now sign in to ${{ host }}.`,
                  ),
                }),
              (error: unknown) => {
                if (isPasskeyPromptDismissed(error)) return;
                toastManager.add({
                  type: "error",
                  title: m(msg("Could not save a passkey")),
                  description: error instanceof Error ? error.message : undefined,
                });
              },
            );
          },
        },
      });
    })().catch(() => undefined);
  }, [m]);

  return null;
}
