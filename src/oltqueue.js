// [DOC] El BNG atiende de a una las operaciones que abren sesion en la misma OLT.
const chains = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function withOlt(oltName, fn, latencyMs = 0) {
  const previous = chains.get(oltName) ?? Promise.resolve();
  const run = previous.then(async () => {
    if (latencyMs > 0) await sleep(latencyMs);
    return fn();
  });
  chains.set(oltName, run.catch(() => {}));
  return run;
}
