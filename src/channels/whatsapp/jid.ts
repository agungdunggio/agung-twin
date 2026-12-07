export interface LidLookup {
  getPNForLID(lid: string): Promise<string | null>;
}

export function stripDeviceSuffix(jid: string): string {
  const [userPart, domain] = jid.split('@');
  if (!userPart || !domain) return jid;
  const baseUser = userPart.split(':')[0] ?? userPart;
  return `${baseUser}@${domain}`;
}

export function isLidJid(jid: string): boolean {
  return jid.endsWith('@lid');
}

export function isPnJid(jid: string): boolean {
  return jid.endsWith('@s.whatsapp.net');
}

export interface ResolveCanonicalJidParams {
  rawJid: string;
  altJid?: string | null;
  lidToPnCache: Map<string, string>;
  lidLookup?: LidLookup;
  maxCacheSize?: number;
  allowCacheWrite?: boolean;
}

export function setBoundedCacheEntry<K, V>(
  cache: Map<K, V>,
  key: K,
  value: V,
  maxSize: number
): void {
  if (maxSize <= 0) return;
  if (!cache.has(key) && cache.size >= maxSize) {
    const oldest = cache.keys().next();
    if (!oldest.done) {
      cache.delete(oldest.value);
    }
  }
  cache.set(key, value);
}

export async function resolveCanonicalJid(params: ResolveCanonicalJidParams): Promise<string> {
  const cleanRaw = stripDeviceSuffix(params.rawJid);
  const cleanAlt = params.altJid ? stripDeviceSuffix(params.altJid) : undefined;
  const maxCacheSize = params.maxCacheSize ?? 500;
  const allowCacheWrite = params.allowCacheWrite ?? true;

  if (!isLidJid(cleanRaw)) {
    if (allowCacheWrite && isPnJid(cleanRaw) && cleanAlt && isLidJid(cleanAlt)) {
      setBoundedCacheEntry(params.lidToPnCache, cleanAlt, cleanRaw, maxCacheSize);
    }
    return cleanRaw;
  }

  if (cleanAlt && isPnJid(cleanAlt)) {
    if (allowCacheWrite) {
      setBoundedCacheEntry(params.lidToPnCache, cleanRaw, cleanAlt, maxCacheSize);
    }
    return cleanAlt;
  }

  const cached = params.lidToPnCache.get(cleanRaw);
  if (cached) return cached;

  if (params.lidLookup) {
    try {
      const resolved = await params.lidLookup.getPNForLID(cleanRaw);
      if (resolved) {
        const cleanResolved = stripDeviceSuffix(resolved);
        if (isPnJid(cleanResolved)) {
          if (allowCacheWrite) {
            setBoundedCacheEntry(params.lidToPnCache, cleanRaw, cleanResolved, maxCacheSize);
          }
          return cleanResolved;
        }
      }
    } catch {
      // Fall back to cleanRaw if LID mapping lookup fails
    }
  }

  return cleanRaw;
}
