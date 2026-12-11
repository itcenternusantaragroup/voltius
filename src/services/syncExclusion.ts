import type { BlobPayload } from "./sync";

/**
 * The object-id segment of a secret key.
 *
 * Secret keys are `<type>:<objectId>` or `<type>:<objectId>:<field>`
 * (e.g. `password:<id>`, `key:<id>:private`). The object id is the second
 * `:`-delimited token; returns null when there is no such token.
 */
export function secretObjectId(secretKey: string): string | null {
  const parts = secretKey.split(":");
  return parts.length >= 2 ? parts[1] : null;
}

/**
 * Drop array elements whose `id` is in `excluded` and re-serialize.
 * Returns the input string unchanged if nothing matches, or if the content is
 * not a JSON array (defensive — never throws).
 */
export function filterEntityArrayJson(json: string, excluded: Set<string>): string {
  let arr: unknown;
  try {
    arr = JSON.parse(json);
  } catch {
    return json;
  }
  if (!Array.isArray(arr)) return json;
  const kept = arr.filter(
    (e) => !(e && typeof e === "object" && excluded.has((e as { id?: unknown }).id as string)),
  );
  return kept.length === arr.length ? json : JSON.stringify(kept);
}

/**
 * Return a copy of a decrypted remote payload with sync-excluded objects
 * removed, so remote state can neither modify nor resurrect them locally.
 *
 * Filters the given `entityFiles` (drops excluded ids) and the secret maps
 * (drops keys whose object-id segment is excluded, from BOTH `secrets` and
 * `secret_clocks` so no omission reads as a tombstone). Non-entity files pass
 * through untouched. The input payload is not mutated. Returns the same object
 * reference when the excluded set is empty (cheap no-op).
 */
export function filterRemoteExcluded(
  payload: BlobPayload,
  excludedIds: Iterable<string>,
  entityFiles: readonly string[],
): BlobPayload {
  const excluded = new Set(excludedIds);
  if (excluded.size === 0) return payload;

  const files: Record<string, string> = { ...payload.files };
  for (const f of entityFiles) {
    const content = files[f];
    if (content != null) files[f] = filterEntityArrayJson(content, excluded);
  }

  return {
    files,
    ...filterSecrets(payload, (id) => !(id != null && excluded.has(id))),
  };
}

export type SecretMaps = Required<Pick<BlobPayload, "secrets" | "secret_clocks">>;

/** Both maps filtered alike, so no dropped secret leaves a clock behind to read as a tombstone. */
export function filterSecrets(
  payload: BlobPayload,
  keep: (objectId: string | null) => boolean,
): SecretMaps {
  const filterMap = (m: Record<string, string> | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(m ?? {})) if (keep(secretObjectId(k))) out[k] = v;
    return out;
  };
  return { secrets: filterMap(payload.secrets), secret_clocks: filterMap(payload.secret_clocks) };
}

/**
 * Collect every entity id that must not participate in sync: any id whose
 * `isObjectSynced(id, type)` is false (covers both individually-excluded ids
 * and every id of a sync-disabled type), unioned with `rawExcludedIds`.
 */
export function collectExcludedIds(
  entitiesByType: Array<{ type: string; ids: string[] }>,
  isObjectSynced: (id: string, type: string) => boolean,
  rawExcludedIds: string[] = [],
): string[] {
  const out = new Set<string>(rawExcludedIds);
  for (const { type, ids } of entitiesByType) {
    for (const id of ids) if (!isObjectSynced(id, type)) out.add(id);
  }
  return [...out];
}

/**
 * Ids in `payload` that do not belong to `vaultId`, for per-vault sync destinations
 * (gist-sync binds one gist to one vault): entity rows whose `vault_id` is another
 * vault or absent (synced plugins and the like belong to no single vault), plus the
 * object id of every secret not owned by a kept row. Secrets naming no object at
 * all are out of an id filter's reach; callers drop those separately.
 */
export function foreignToVault(payload: BlobPayload, vaultId: string, entityFiles: readonly string[]): string[] {
  const keep = new Set<string>();
  const foreign = new Set<string>();
  for (const f of entityFiles) {
    let rows: unknown;
    try { rows = JSON.parse(payload.files[f] ?? "[]"); } catch { continue; }
    if (!Array.isArray(rows)) continue;
    for (const row of rows as Array<{ id?: unknown; vault_id?: unknown }>) {
      if (typeof row?.id !== "string") continue;
      (row.vault_id === vaultId ? keep : foreign).add(row.id);
    }
  }
  for (const key of [...Object.keys(payload.secrets ?? {}), ...Object.keys(payload.secret_clocks ?? {})]) {
    const id = secretObjectId(key);
    if (id != null && !keep.has(id)) foreign.add(id);
  }
  for (const id of keep) foreign.delete(id);
  return [...foreign];
}

/** `payload` cut down to `vaultId`: its entity rows and their secrets, nothing else. */
export function restrictToVault(
  payload: BlobPayload,
  vaultId: string,
  entityFiles: readonly string[],
  alsoExcluded: Iterable<string> = [],
): BlobPayload {
  const filtered = filterRemoteExcluded(payload, [...foreignToVault(payload, vaultId, entityFiles), ...alsoExcluded], entityFiles);
  const files: Record<string, string> = {};
  for (const f of entityFiles) if (filtered.files[f] != null) files[f] = filtered.files[f];
  return { files, ...filterSecrets(filtered, (id) => id != null) };
}
