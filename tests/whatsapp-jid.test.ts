import { describe, expect, it, vi } from 'vitest';
import { resolveCanonicalJid, stripDeviceSuffix } from '../src/channels/whatsapp/jid.js';

describe('whatsapp JID resolution', () => {
  it('strips :device suffix from PN and LID JIDs', () => {
    expect(stripDeviceSuffix('6280000000000:0@s.whatsapp.net')).toBe('6280000000000@s.whatsapp.net');
    expect(stripDeviceSuffix('100000000000001:78@lid')).toBe('100000000000001@lid');
    expect(stripDeviceSuffix('6280000000000@s.whatsapp.net')).toBe('6280000000000@s.whatsapp.net');
  });

  it('resolves @lid using altJid (@s.whatsapp.net) and caches mapping', async () => {
    const cache = new Map<string, string>();
    const resolved = await resolveCanonicalJid({
      rawJid: '100000000000001:78@lid',
      altJid: '6280000000000:0@s.whatsapp.net',
      lidToPnCache: cache,
    });

    expect(resolved).toBe('6280000000000@s.whatsapp.net');
    expect(cache.get('100000000000001@lid')).toBe('6280000000000@s.whatsapp.net');
  });

  it('resolves @lid from cache when altJid is omitted', async () => {
    const cache = new Map<string, string>([
      ['100000000000001@lid', '6280000000000@s.whatsapp.net'],
    ]);
    const lidLookup = { getPNForLID: vi.fn(async () => null) };

    const resolved = await resolveCanonicalJid({
      rawJid: '100000000000001@lid',
      lidToPnCache: cache,
      lidLookup,
    });

    expect(resolved).toBe('6280000000000@s.whatsapp.net');
    expect(lidLookup.getPNForLID).not.toHaveBeenCalled();
  });

  it('resolves @lid via lidLookup.getPNForLID and caches stripped PN', async () => {
    const cache = new Map<string, string>();
    const lidLookup = {
      getPNForLID: vi.fn(async () => '6280000000000:0@s.whatsapp.net'),
    };

    const resolved = await resolveCanonicalJid({
      rawJid: '100000000000001@lid',
      lidToPnCache: cache,
      lidLookup,
    });

    expect(resolved).toBe('6280000000000@s.whatsapp.net');
    expect(lidLookup.getPNForLID).toHaveBeenCalledWith('100000000000001@lid');
    expect(cache.get('100000000000001@lid')).toBe('6280000000000@s.whatsapp.net');
  });

  it('caches reverse mapping when rawJid is PN and altJid is @lid', async () => {
    const cache = new Map<string, string>();

    const resolved = await resolveCanonicalJid({
      rawJid: '6280000000000:2@s.whatsapp.net',
      altJid: '100000000000001:78@lid',
      lidToPnCache: cache,
    });

    expect(resolved).toBe('6280000000000@s.whatsapp.net');
    expect(cache.get('100000000000001@lid')).toBe('6280000000000@s.whatsapp.net');
  });

  it('falls back to stripped @lid when lidLookup returns null or throws', async () => {
    const cache = new Map<string, string>();

    const resNull = await resolveCanonicalJid({
      rawJid: '100000000000001:12@lid',
      lidToPnCache: cache,
      lidLookup: { getPNForLID: async () => null },
    });
    expect(resNull).toBe('100000000000001@lid');

    const resErr = await resolveCanonicalJid({
      rawJid: '100000000000002@lid',
      lidToPnCache: cache,
      lidLookup: {
        getPNForLID: async () => {
          throw new Error('lookup failed');
        },
      },
    });
    expect(resErr).toBe('100000000000002@lid');
  });
});
