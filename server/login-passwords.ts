import { availableParallelism } from "node:os";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

type Job = {
  password: string;
  hash: string;
  resolve: (matches: boolean) => void;
  reject: (error: Error) => void;
};
type Slot = { worker: Worker; job?: Job };
const maxWorkers = Math.max(1, Math.min(4, availableParallelism() - 1));
const slots = new Set<Slot>();
const pending: Job[] = [];
const bcryptPath = createRequire(import.meta.url).resolve("bcryptjs");

// bcryptjs yields on the JS event loop; a burst still consumes the same CPU
// that serves exam requests. Run comparisons on a bounded set of workers.
function pump() {
  while (pending.length) {
    let slot = [...slots].find((candidate) => !candidate.job);
    if (!slot) {
      if (slots.size >= maxWorkers) return;
      try {
        slot = startWorker();
      } catch (error) {
        const failed = pending.splice(0);
        for (const job of failed) job.reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    }
    const job = pending.shift()!;
    slot.job = job;
    slot.worker.ref();
    slot.worker.postMessage({ password: job.password, hash: job.hash });
  }
}

function startWorker(): Slot {
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const bcrypt = require(workerData);
    parentPort.on("message", ({password, hash}) => {
      try { parentPort.postMessage({ matches: bcrypt.compareSync(password, hash) }); }
      catch (error) { parentPort.postMessage({ error: error.message }); }
    });
  `, { eval: true, workerData: bcryptPath });
  const slot: Slot = { worker };
  slots.add(slot);
  worker.on("message", (response: { matches: boolean; error?: string }) => {
    const job = slot.job;
    slot.job = undefined;
    worker.unref();
    if (response.error) job?.reject(new Error(response.error));
    else job?.resolve(response.matches);
    pump();
  });
  const failed = (error: Error) => {
    if (!slots.delete(slot)) return;
    slot.job?.reject(error);
    if (!slots.size) {
      for (const job of pending.splice(0)) job.reject(error);
    } else {
      pump();
    }
  };
  worker.on("error", failed);
  worker.on("exit", () => failed(new Error("Password verification worker exited.")));
  worker.unref();
  return slot;
}

export function compareLoginPassword(password: string, hash: string): Promise<boolean> {
  if (pending.length >= 1024) return Promise.reject(new Error("Password verification queue is full."));
  return new Promise((resolve, reject) => {
    pending.push({ password, hash, resolve, reject });
    pump();
  });
}
