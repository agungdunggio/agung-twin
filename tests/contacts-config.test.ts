import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contactConfigSchema, loadContactsConfig } from '../src/config/contacts.js';

const baseContact = {
  id: 'target-1',
  externalId: '6280000000000@s.whatsapp.net',
  displayName: 'Budi',
  relationship: 'teman',
};

describe('contactConfigSchema & loadContactsConfig', () => {
  it('applies safe defaults for languageStyle and closeness when omitted', () => {
    const parsed = contactConfigSchema.parse(baseContact);

    expect(parsed.languageStyle).toBe('auto');
    expect(parsed.closeness).toBe('normal');
    expect(parsed.channel).toBe('whatsapp');
    expect(parsed.styleNotes).toBe('');
    expect(parsed.enabled).toBe(true);
  });

  it('accepts all valid languageStyle and closeness enum values', () => {
    for (const languageStyle of ['local', 'general', 'auto'] as const) {
      for (const closeness of ['close', 'normal', 'distant'] as const) {
        const parsed = contactConfigSchema.parse({
          ...baseContact,
          languageStyle,
          closeness,
        });
        expect(parsed.languageStyle).toBe(languageStyle);
        expect(parsed.closeness).toBe(closeness);
      }
    }
  });

  it('rejects invalid languageStyle or closeness values', () => {
    expect(() =>
      contactConfigSchema.parse({ ...baseContact, languageStyle: 'slang' })
    ).toThrow();
    expect(() =>
      contactConfigSchema.parse({ ...baseContact, closeness: 'stranger' })
    ).toThrow();
  });

  it('loads contacts JSON with defaults and explicit overrides while normalizing JIDs', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'agung-twin-contacts-test-'));
    try {
      const filePath = join(tmpDir, 'contacts.json');
      writeFileSync(
        filePath,
        JSON.stringify([
          {
            ...baseContact,
            externalId: '080000000001',
          },
          {
            ...baseContact,
            id: 'target-2',
            externalId: '080000000002',
            languageStyle: 'local',
            closeness: 'close',
          },
        ]),
        'utf-8'
      );

      const loaded = await loadContactsConfig(filePath);
      expect(loaded).toHaveLength(2);
      expect(loaded[0]).toMatchObject({
        id: 'target-1',
        externalId: '6280000000001@s.whatsapp.net',
        languageStyle: 'auto',
        closeness: 'normal',
      });
      expect(loaded[1]).toMatchObject({
        id: 'target-2',
        externalId: '6280000000002@s.whatsapp.net',
        languageStyle: 'local',
        closeness: 'close',
      });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves optional per-contact overrides alongside default and explicit dialect/closeness profiles', () => {
    const withDefaults = contactConfigSchema.parse({
      ...baseContact,
      responseMode: 'fast',
      debounceMs: 2_500,
      replyDelayMinMs: 1_000,
      replyDelayMaxMs: 3_000,
      autoPauseMinutes: 15,
      styleSampleFile: 'target-1.json',
    });

    expect(withDefaults).toMatchObject({
      languageStyle: 'auto',
      closeness: 'normal',
      responseMode: 'fast',
      debounceMs: 2_500,
      replyDelayMinMs: 1_000,
      replyDelayMaxMs: 3_000,
      autoPauseMinutes: 15,
      styleSampleFile: 'target-1.json',
    });

    const withExplicit = contactConfigSchema.parse({
      ...baseContact,
      languageStyle: 'general',
      closeness: 'distant',
      responseMode: 'slow',
      autoPauseMinutes: 45,
    });

    expect(withExplicit).toMatchObject({
      languageStyle: 'general',
      closeness: 'distant',
      responseMode: 'slow',
      autoPauseMinutes: 45,
    });
  });
});
