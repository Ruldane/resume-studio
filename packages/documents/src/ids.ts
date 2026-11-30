const PREFIX = /^[A-Za-z0-9_-]{1,24}$/;

function randomHex(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().replace(/-/g, '');
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = c.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('No cryptographic random source available for id generation');
}

/**
 * Short opaque local id for sections, entries and blocks: `<prefix>-<12 hex>` (48 random bits from
 * `crypto.randomUUID`). Always matches the domain `LocalId` pattern `/^[A-Za-z0-9_-]+$/`.
 */
export function newLocalId(prefix: string): string {
  if (!PREFIX.test(prefix)) throw new Error(`Invalid local id prefix "${prefix}"`);
  return `${prefix}-${randomHex().slice(0, 12)}`;
}

/** Generates an id with `prefix` that is not in `taken`. */
export function uniqueLocalId(prefix: string, taken: ReadonlySet<string>): string {
  for (;;) {
    const id = newLocalId(prefix);
    if (!taken.has(id)) return id;
  }
}
