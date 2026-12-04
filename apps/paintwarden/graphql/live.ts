import { GraphQLError } from "graphql";

import { authorizeVault, hostRefused, sameOrigin } from "../lib/auth.ts";
import {
  currentPluginInstallJob,
  watchPluginInstall,
  type PluginInstallJob,
} from "../lib/catalog-install-jobs.ts";

import { invalidationSince, type Invalidation } from "./changes.ts";

type Live = { changes: Invalidation | null; pluginInstallProgress: PluginInstallJob | null };

function assertAccess(request: Request) {
  const denied =
    hostRefused(request) ||
    (!sameOrigin(request) ? new Response(null, { status: 403 }) : authorizeVault(request));
  if (denied)
    throw new GraphQLError("Vault access ended", {
      extensions: { code: "UNAUTHENTICATED", http: { status: denied.status } },
    });
}

// One bounded, coalescing watcher supplies both immediate job updates and the heartbeat
// for durable invalidation catchup / idle authorization. No racing child next() calls or
// async-generator return() blocked behind an idle read.
export function subscribeLive(
  request: Request,
  cursor: { epoch: string; since: number },
  intervalMs = 1000,
): AsyncIterableIterator<{ vaultLive: Live }> {
  const stream = watchPluginInstall(request.signal, intervalMs);
  let closed = false;
  let initial = true;
  let previousJob: string | undefined;
  const close = () => {
    closed = true;
    return stream.return();
  };
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      try {
        while (!closed) {
          const result = await stream.next();
          if (closed || request.signal.aborted || result.done) break;
          assertAccess(request);
          const event = invalidationSince(cursor);
          const changed =
            initial || event.reset || event.epoch !== cursor.epoch || event.seq !== cursor.since;
          const job = currentPluginInstallJob();
          const jobIdentity = JSON.stringify(job);
          const emit = changed || jobIdentity !== previousJob;
          initial = false;
          previousJob = jobIdentity;
          cursor = { epoch: event.epoch, since: event.seq };
          if (emit)
            return {
              done: false as const,
              value: {
                vaultLive: { changes: changed ? event : null, pluginInstallProgress: job },
              },
            };
        }
        await close();
        return { done: true as const, value: undefined };
      } catch (error) {
        await close();
        throw error;
      }
    },
    async return() {
      await close();
      return { done: true as const, value: undefined };
    },
    async throw(error: unknown) {
      await close();
      throw error;
    },
  };
}
