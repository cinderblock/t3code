import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import { environmentEndpointUrl } from "./endpoint.ts";
import {
  executeEnvironmentHttpRequest,
  hedgeIdempotentRequest,
  makeEnvironmentHttpApiGroupClient,
} from "../rpc/http.ts";

const DEFAULT_REMOTE_REQUEST_TIMEOUT_MS = 10_000;
const BUSY_BACKEND_MAX_ATTEMPTS = 3;
const BUSY_BACKEND_RETRY_DELAY = "1 second";

export const fetchRemoteEnvironmentDescriptor = Effect.fn(
  "clientRuntime.environment.fetchRemoteEnvironmentDescriptor",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly timeoutMs?: number;
  readonly hedge?: boolean;
  /**
   * Retry a timed-out read: only for this device's own backend, which can miss the deadline
   * while busy right after startup. A remote route's check and connect deadlines assume one
   * try; tripling them kept an unreachable route from yielding to one that answers.
   */
  readonly retryWhileBusy?: boolean;
}) {
  const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "metadata");
  const request = client.descriptor();
  const read = executeEnvironmentHttpRequest(
    environmentEndpointUrl(input.httpBaseUrl, "/.well-known/t3/environment"),
    input.timeoutMs ?? DEFAULT_REMOTE_REQUEST_TIMEOUT_MS,
    input.hedge === false ? request : hedgeIdempotentRequest(request),
  );
  if (input.retryWhileBusy !== true) return yield* read;
  return yield* read.pipe(
    Effect.retry({
      schedule: Schedule.spaced(BUSY_BACKEND_RETRY_DELAY),
      times: BUSY_BACKEND_MAX_ATTEMPTS - 1,
      while: (error) => error._tag === "RemoteEnvironmentAuthTimeoutError",
    }),
  );
});
