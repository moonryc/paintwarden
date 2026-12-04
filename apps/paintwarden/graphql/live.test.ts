import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import type { InstallContext } from "../lib/catalog-install-context.ts";

const directory = mkdtempSync(path.join(tmpdir(), "paintwarden-live-"));
process.env.DATA_DIR = directory;
delete process.env.DATABASE_PATH;
process.env.HOST = "127.0.0.1";
process.env.NODE_ENV = "test";
const { getSqlite } = await import("../db/index.ts");
const { changeLogEpoch, currentChangeSeq } = await import("../db/change-log.ts");
const { startPluginInstall, watchPluginInstall, pluginInstallRunning } =
  await import("../lib/catalog-install-jobs.ts");
const { subscribeLive } = await import("./live.ts");
const sqlite = getSqlite();
const token = "c".repeat(64);
const tokenHash = createHash("sha256").update(token).digest("hex");
function owner() {
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO vault_account(id,username,password_hash,require_sign_in) VALUES(1,'fixture','not-a-real-hash',1)",
    )
    .run();
  sqlite
    .prepare("INSERT OR REPLACE INTO vault_sessions(token_hash,expires_at) VALUES(?,?)")
    .run(tokenHash, Date.now() + 60_000);
}
function request(signal?: AbortSignal) {
  return new Request("http://127.0.0.1:3000/api/graphql/stream", {
    headers: { authorization: `Bearer ${token}` },
    signal,
  });
}
const cursor = () => ({ epoch: changeLogEpoch, since: currentChangeSeq(sqlite) });
function addPaint(id: number) {
  sqlite
    .prepare(
      "INSERT INTO paint_catalog(id,brand,range,name,color_hex) VALUES(?,'Test','Base','Live','#123456')",
    )
    .run(`user:00000000-0000-4000-8000-${String(id).padStart(12, "0")}`);
}
async function promptly<T>(promise: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Subscription did not settle promptly")), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function installSettled() {
  const stream = watchPluginInstall(new AbortController().signal, 5);
  try {
    for await (const job of stream) if (job && !pluginInstallRunning()) return job;
  } finally {
    await stream.return();
  }
  return undefined;
}

test("combined live subscription keeps durable changes and install snapshots on one bounded watcher", async (t) => {
  owner();
  try {
    await t.test("immediate null job snapshot includes durable catchup and reset recovery", async () => {
      const baseline = cursor();
      addPaint(1);
      const stream = subscribeLive(request(), baseline, 60_000);
      try {
        const initial = await promptly(stream.next());
        assert.equal(initial.done, false);
        assert.equal(initial.value.vaultLive.pluginInstallProgress, null);
        assert.equal(initial.value.vaultLive.changes!.seq, currentChangeSeq(sqlite));
        assert.equal(initial.value.vaultLive.changes!.reset, false);
        assert.ok(initial.value.vaultLive.changes!.families.includes("LIBRARY"));
      } finally {
        await stream.return!();
      }
      for (const baseline of [
        { epoch: "", since: 0 },
        { epoch: changeLogEpoch, since: currentChangeSeq(sqlite) + 1 },
      ]) {
        const reset = subscribeLive(request(), baseline);
        try {
          assert.equal((await reset.next()).value!.vaultLive.changes!.reset, true);
        } finally {
          await reset.return!();
        }
      }
    });

    await t.test(
      "jobs wake immediately; invalidation-only events retain the current job snapshot",
      async () => {
        const stream = subscribeLive(request(), cursor(), 60_000);
        const release = deferred();
        const started = deferred();
        let progress!: NonNullable<InstallContext["progress"]>;
        try {
          await stream.next();
          const waiting = stream.next();
          const job = startPluginInstall(async (context) => {
            progress = context.progress!;
            started.release();
            await release.promise;
          });
          const update = (await promptly(waiting)).value!.vaultLive;
          assert.equal(update.changes, null);
          assert.equal(update.pluginInstallProgress!.id, job.id);
          await started.promise;
          const waitingProgress = stream.next();
          progress("images", 2, 10);
          const imageUpdate = (await promptly(waitingProgress)).value!.vaultLive;
          assert.equal(imageUpdate.changes, null);
          assert.equal(imageUpdate.pluginInstallProgress!.stage, "IMAGES");
          // A fresh subscriber immediately receives the running job and durable catchup together.
          const baseline = cursor();
          addPaint(2);
          const resumed = subscribeLive(request(), baseline, 5);
          try {
            const catchup = (await promptly(resumed.next())).value!.vaultLive;
            assert.ok(catchup.changes!.seq > baseline.since);
            assert.equal(catchup.pluginInstallProgress!.id, job.id);
            assert.equal(catchup.pluginInstallProgress!.done, 2);
            const pending = resumed.next();
            addPaint(3);
            const invalidation = (await promptly(pending)).value!.vaultLive;
            assert.ok(invalidation.changes!.seq > catchup.changes!.seq);
            assert.equal(invalidation.pluginInstallProgress!.id, job.id);
            assert.equal(invalidation.pluginInstallProgress!.done, 2);
          } finally {
            await resumed.return!();
          }
          const finished = stream.next();
          release.release();
          const terminal = (await promptly(finished)).value!.vaultLive;
          assert.equal(terminal.pluginInstallProgress!.stage, "SUCCEEDED");
          assert.equal(terminal.pluginInstallProgress!.percent, 100);
        } finally {
          release.release();
          await stream.return!();
          await promptly(installSettled());
        }
      },
    );

    await t.test(
      "idle heartbeats do not emit duplicate payloads and still expire authorization",
      async () => {
        const stream = subscribeLive(request(), cursor(), 5);
        try {
          await stream.next();
          const waiting = stream.next();
          // After an idle authorization heartbeat, the pending read must reject, not return a duplicate job.
          sqlite.prepare("UPDATE vault_sessions SET expires_at=0 WHERE token_hash=?").run(tokenHash);
          await assert.rejects(promptly(waiting), (error: unknown) => {
            assert.equal((error as { extensions: { code: string } }).extensions.code, "UNAUTHENTICATED");
            return true;
          });
          assert.equal((await stream.next()).done, true);
        } finally {
          await stream.return!();
          owner();
        }
      },
    );

    await t.test("return, throw and request abort promptly release pending reads and listeners", async () => {
      for (const end of ["return", "throw", "abort"] as const) {
        const controller = new AbortController();
        const incoming = request(controller.signal);
        const listenersBefore = getEventListeners(incoming.signal, "abort").length;
        const stream = subscribeLive(incoming, cursor(), 60_000);
        await stream.next();
        assert.equal(getEventListeners(incoming.signal, "abort").length, listenersBefore + 1);
        const pending = stream.next();
        if (end === "abort") controller.abort();
        else if (end === "throw") await assert.rejects(stream.throw!(new Error("end")), /end/);
        else await promptly(stream.return!());
        assert.equal((await promptly(pending)).done, true);
        assert.equal(getEventListeners(incoming.signal, "abort").length, listenersBefore);
        assert.equal((await stream.next()).done, true);
      }
      const controller = new AbortController();
      controller.abort();
      const incoming = request(controller.signal);
      const stream = subscribeLive(incoming, cursor());
      assert.equal((await promptly(stream.next())).done, true);
      assert.equal(getEventListeners(incoming.signal, "abort").length, 0);
    });
  } finally {
    sqlite.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
