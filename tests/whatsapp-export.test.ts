import { describe, expect, it } from 'vitest';
import {
  buildStyleSample,
  parseWhatsAppExportText,
} from '../src/importers/whatsapp-export.js';

describe('WhatsApp export importer', () => {
  it('parses Android & iOS formats, multiline messages, and skips omitted media', () => {
    const raw = [
      '12/04/26, 21.30 - Budi: halo bro',
      '12/04/26, 21.30 - Budi: <Media omitted>',
      '12/04/26, 21.31 - Raka: eh halo bud',
      'knp nih?',
      '[12/04/2026, 21:32:10] Budi: mau nanya soal project',
      '[12/04/2026, 21:33:00] Raka: gas',
      '[12/04/2026, 21:33:05] Raka: kirim aja detailnya',
    ].join('\n');

    const lines = parseWhatsAppExportText(raw);
    expect(lines).toHaveLength(5);
    expect(lines[1]?.text).toBe('eh halo bud\nknp nih?');

    const sample = buildStyleSample(lines, 'Raka');
    expect(sample.stats.totalOwnerMessages).toBe(3);
    expect(sample.stats.lowercaseRatio).toBe(1);
    expect(sample.stats.multiBubbleRatio).toBe(0.5);
    expect(sample.examples).toEqual([
      {
        contactBubbles: ['halo bro'],
        ownerBubbles: ['eh halo bud\nknp nih?'],
      },
      {
        contactBubbles: ['mau nanya soal project'],
        ownerBubbles: ['gas', 'kirim aja detailnya'],
      },
    ]);
  });

  it('filters iOS system lines, deleted messages, and omitted media variants', () => {
    const raw = [
      '[29/11/26, 17.46.41] ~Sari: \u200EMessages and calls are end-to-end encrypted. Only people in this chat can read, listen to, or share them.',
      '[29/11/26, 17.41.55] ~Sari: \u200EThis message was deleted.',
      '[29/11/26, 17.41.56] ~Sari: \u200Eimage omitted',
      '[29/11/26, 17.41.57] ~Sari: \u200Esticker omitted',
      '[29/11/26, 17.42.00] ~Sari: Missed voice call',
      '[29/11/26, 17.42.25] Raka Pratama: oke siap',
    ].join('\n');

    const lines = parseWhatsAppExportText(raw);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual({
      timestamp: '29/11/26, 17.42.25',
      sender: 'Raka Pratama',
      text: 'oke siap',
    });
  });
});
