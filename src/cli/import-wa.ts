import { mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnv } from '../config/env.js';
import { buildStyleSample, parseWhatsAppExportText } from '../importers/whatsapp-export.js';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

async function main(): Promise<void> {
  const env = loadEnv({ requireAiKey: false });
  const filePath = getArg('--file');
  const ownerName = getArg('--owner') ?? 'Owner';
  const contactId = getArg('--contact-id') ?? 'target-1';

  if (!filePath) {
    console.error('Usage: pnpm import:wa -- --file <path-to-chat.txt> --owner "Nama Kamu" --contact-id target-1');
    process.exit(1);
  }

  const rawText = await readFile(filePath, 'utf-8');
  const lines = parseWhatsAppExportText(rawText);
  const sample = buildStyleSample(lines, ownerName);

  if (sample.stats.totalOwnerMessages === 0) {
    const detectedSenders = [...new Set(lines.map((l) => l.sender))];
    console.error(`Tidak ditemukan pesan untuk --owner "${ownerName}".`);
    if (detectedSenders.length > 0) {
      console.error(`Pengirim yang terdeteksi di file: ${detectedSenders.map((s) => `"${s}"`).join(', ')}`);
      console.error(`Coba jalankan ulang dengan: --owner "${detectedSenders[0]}"`);
    }
    process.exit(1);
  }

  mkdirSync(env.STYLE_SAMPLES_DIR, { recursive: true });
  const outPath = join(env.STYLE_SAMPLES_DIR, `${contactId}.json`);
  await writeFile(outPath, JSON.stringify(sample, null, 2), 'utf-8');

  console.log(`Berhasil import style sample -> ${outPath}`);
  console.log(`- Total pesan ${ownerName}: ${sample.stats.totalOwnerMessages}`);
  console.log(`- Rata-rata panjang bubble: ${sample.stats.avgCharsPerBubble} karakter`);
  console.log(`- Contoh percakapan tersimpan: ${sample.examples.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
