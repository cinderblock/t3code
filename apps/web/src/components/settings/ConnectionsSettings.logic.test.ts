import { pairingShareOptions } from "@t3tools/client-runtime/environment-access";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";
import {
  isServerNetworkAccessible,
  publicOriginAdvertisedEndpoints,
  resolveLocalVersionStatusLabel,
} from "./ConnectionsSettings.logic";

describe("publicOriginAdvertisedEndpoints", () => {
  it("offers a public URL as a shareable endpoint that pairs on the URL itself", () => {
    const endpoints = publicOriginAdvertisedEndpoints(["https://t3.example.com"]);
    expect(endpoints).toMatchObject([
      {
        label: "t3.example.com",
        httpBaseUrl: "https://t3.example.com/",
        reachability: "public",
      },
    ]);
    // Pairing through app.t3.codes would leave no way to save a passkey for this origin.
    expect(
      pairingShareOptions({
        endpoints,
        credential: "abc",
        hostedAppUrl: "https://app.t3.codes",
      }),
    ).toMatchObject([{ url: "https://t3.example.com/pair#token=abc", qrShareable: true }]);
  });
});

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("resolveLocalVersionStatusLabel", () => {
  const baseState: DesktopUpdateState = {
    enabled: true,
    channel: "latest",
    status: "up-to-date",
    currentVersion: "0.1.16",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: "2026-12-17T00:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: false,
    releaseNotes: [],
    omittedReleaseCount: 0,
  };

  it.each([
    { errorContext: "check", availableVersion: null, expected: "Could not check for updates" },
    { errorContext: "download", availableVersion: null, expected: "Update failed" },
    { errorContext: "download", availableVersion: "0.1.17", expected: "Update 0.1.17 available" },
  ] as const)("labels a failed $errorContext with $availableVersion", (row) => {
    expect(
      resolveLocalVersionStatusLabel({
        ...baseState,
        status: "error",
        errorContext: row.errorContext,
        availableVersion: row.availableVersion,
        canRetry: row.availableVersion !== null,
      }),
    ).toBe(row.expected);
  });
});
