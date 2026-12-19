/**
 * Fixed namespace UUID for Money Insight -> fin-catch capital bridge.
 * Generated once; changing this value breaks deterministic row/decision IDs.
 */
export const FC_MI_BRIDGE_NS = "63535aca-9ae7-4c5b-9c31-9703ada90e62";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidToBytes(uuid: string): Uint8Array {
  if (!UUID_REGEX.test(uuid)) {
    throw new Error(`Invalid UUID namespace: ${uuid}`);
  }
  const hex = uuid.replace(/-/g, "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Compute an RFC 4122 UUIDv5 (SHA-1 name-based UUID) using Web Crypto.
 */
export async function uuidV5(namespace: string, name: string): Promise<string> {
  const namespaceBytes = uuidToBytes(namespace);
  const nameBytes = new TextEncoder().encode(name);
  const input = new Uint8Array(namespaceBytes.length + nameBytes.length);
  input.set(namespaceBytes, 0);
  input.set(nameBytes, namespaceBytes.length);

  const digest = await crypto.subtle.digest("SHA-1", input);
  const hashBytes = new Uint8Array(digest).slice(0, 16);

  // Set version to 5 (0101xxxx) and variant to RFC 4122 (10xxxxxx).
  hashBytes[6] = (hashBytes[6] & 0x0f) | 0x50;
  hashBytes[8] = (hashBytes[8] & 0x3f) | 0x80;

  return bytesToUuid(hashBytes);
}

/**
 * Deterministic CapitalTransaction ID for an imported Money Insight transfer leg.
 */
export function miFlowRowId(legTxId: string): Promise<string> {
  return uuidV5(FC_MI_BRIDGE_NS, `mi:${legTxId}`);
}

/**
 * Deterministic CapitalImportDecision ID for an ignored Money Insight transfer leg.
 */
export function miFlowIgnoreDecisionId(legTxId: string): Promise<string> {
  return uuidV5(FC_MI_BRIDGE_NS, `mi-ignore:${legTxId}`);
}
