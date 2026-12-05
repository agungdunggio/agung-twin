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
}

export async function resolveCanonicalJid(params: ResolveCanonicalJidParams): Promise<string> {
  const cleanRaw = stripDeviceSuffix(params.rawJid);
  const cleanAlt = params.altJid ? stripDeviceSuffix(params.altJid) : undefined;

  if (!isLidJid(cleanRaw)) {
    if (isPnJid(cleanRaw) && cleanAlt && isLidJid(cleanAlt)) {
      params.lidToPnCache.set(cleanAlt, cleanRaw);
    }
    return cleanRaw;
  }

  if (cleanAlt && isPnJid(cleanAlt)) {
    params.lidToPnCache.set(cleanRaw, cleanAlt);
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
          params.lidToPnCache.set(cleanRaw, cleanResolved);
          return cleanResolved;
        }
      }
    } catch {
      // Fall back to cleanRaw if LID mapping lookup fails
    }
  }

  return cleanRaw;
}
