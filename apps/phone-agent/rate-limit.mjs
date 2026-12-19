export function createCallRateLimiter({ limit = 5, windowMs = 60_000, clock = () => Date.now() } = {}) {
  const attempts = new Map();
  return {
    allow(identity) {
      const now = clock();
      const recent = (attempts.get(identity) ?? []).filter(timestamp => now - timestamp < windowMs);
      if (recent.length >= limit) { attempts.set(identity, recent); return false; }
      recent.push(now); attempts.set(identity, recent); return true;
    },
    reset(identity) { attempts.delete(identity); },
  };
}
