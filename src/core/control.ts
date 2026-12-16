import {
  contactClosenessSchema,
  contactLanguageStyleSchema,
} from '../config/contacts.js';
import type { BotRepository } from '../db/repository.js';
import type { ContactRow } from '../db/schema.js';
import {
  getResponseModePreset,
  parseResponseMode,
  RESPONSE_MODES,
  type ResponseMode,
} from './response-mode.js';

const GLOBAL_PAUSE_KEY = 'global_paused';
const RESPONSE_MODE_KEY = 'response_mode';
const CLOSENESS_VALUES = contactClosenessSchema.options;
const LANGUAGE_STYLE_VALUES = contactLanguageStyleSchema.options;

function formatModeSummary(mode: ResponseMode): string {
  const preset = getResponseModePreset(mode);
  return `${mode} (debounce ${preset.debounceMs / 1000}s, delay ${preset.replyDelayMinMs / 1000}-${preset.replyDelayMaxMs / 1000}s)`;
}

export class ControlService {
  constructor(
    private readonly repo: BotRepository,
    private readonly defaultAutoPauseMinutes: number,
    private readonly defaultResponseMode: ResponseMode = 'normal'
  ) {}

  async getLiveResponseMode(): Promise<ResponseMode | undefined> {
    const val = await this.repo.getBotState(RESPONSE_MODE_KEY);
    return parseResponseMode(val);
  }

  async getResponseMode(): Promise<ResponseMode> {
    return (await this.getLiveResponseMode()) ?? this.defaultResponseMode;
  }

  async setResponseMode(mode: ResponseMode, now = Date.now()): Promise<void> {
    await this.repo.setBotState(RESPONSE_MODE_KEY, mode, now);
  }

  async isGlobalPaused(): Promise<boolean> {
    const val = await this.repo.getBotState(GLOBAL_PAUSE_KEY);
    return val === 'true';
  }

  async setGlobalPaused(paused: boolean, now = Date.now()): Promise<void> {
    await this.repo.setBotState(GLOBAL_PAUSE_KEY, paused ? 'true' : 'false', now);
  }

  async isContactActive(contact: ContactRow, now = Date.now()): Promise<boolean> {
    if (!contact.enabled) return false;
    if (await this.isGlobalPaused()) return false;

    if (contact.pausedUntil && contact.pausedUntil > now) {
      return false;
    }

    // Clear expired pause automatically
    if (contact.pausedUntil && contact.pausedUntil <= now) {
      await this.repo.setContactPause(contact.id, null, now);
    }

    return true;
  }

  async triggerManualTakeover(
    contact: ContactRow,
    minutes = this.defaultAutoPauseMinutes,
    now = Date.now()
  ): Promise<number> {
    const pausedUntil = now + minutes * 60_000;
    await this.repo.setContactPause(contact.id, pausedUntil, now);
    return pausedUntil;
  }

  async handleCommand(rawText: string, now = Date.now()): Promise<string> {
    const parts = rawText.trim().split(/\s+/);
    const cmd = (parts[0] ?? '').toLowerCase();

    if (cmd === '!help') {
      return [
        '*agung-twin commands:*',
        '• `!status` — cek status bot, mode respon & daftar kontak',
        '• `!mode [fast|normal|slow]` — cek atau ubah kecepatan respon live',
        '• `!profile <nama/id> [closeness|style <nilai>]` — cek atau ubah languageStyle & closeness kontak live',
        '• `!pause [menit]` — pause semua auto-reply (atau `!pause <nama/id> [menit]`)',
        '• `!resume` — aktifkan lagi semua (atau `!resume <nama/id>`)',
        '• `!help` — tampilkan bantuan ini',
      ].join('\n');
    }

    if (cmd === '!status') {
      const [globalPaused, mode, allContacts] = await Promise.all([
        this.isGlobalPaused(),
        this.getResponseMode(),
        this.repo.listContacts(),
      ]);
      const lines = [
        `*Status agung-twin:* ${globalPaused ? 'PAUSED (global)' : 'AKTIF'}`,
        `Mode respon: ${formatModeSummary(mode)}`,
        `Target (${allContacts.length}):`,
      ];

      for (const c of allContacts) {
        const paused = c.pausedUntil && c.pausedUntil > now;
        const remainMin = paused ? Math.ceil((c.pausedUntil! - now) / 60_000) : 0;
        const state = !c.enabled
          ? 'disabled'
          : paused
            ? `paused (${remainMin}m lagi)`
            : 'aktif';
        lines.push(`• ${c.displayName} (${c.id}): ${state}`);
      }
      return lines.join('\n');
    }

    if (cmd === '!mode') {
      return this.handleModeCommand(parts.slice(1), now);
    }

    if (cmd === '!profile') {
      return this.handleProfileCommand(parts.slice(1), now);
    }

    if (cmd === '!pause') {
      return this.handlePauseCommand(parts.slice(1), now);
    }

    if (cmd === '!resume') {
      return this.handleResumeCommand(parts.slice(1), now);
    }

    return 'Command tidak dikenal. Ketik `!help` untuk melihat daftar command.';
  }

  private async handleModeCommand(args: string[], now: number): Promise<string> {
    if (args.length === 0) {
      const current = await this.getResponseMode();
      return [
        `Mode respon aktif: *${formatModeSummary(current)}*`,
        `Pilihan: ${RESPONSE_MODES.join(', ')} (contoh: \`!mode fast\`)`,
      ].join('\n');
    }

    const parsed = parseResponseMode(args[0]);
    if (!parsed) {
      return `Mode "${args[0]}" tidak valid. Pilih salah satu: ${RESPONSE_MODES.join(', ')}.`;
    }

    await this.setResponseMode(parsed, now);
    return `Mode respon diubah ke *${formatModeSummary(parsed)}*.`;
  }

  private async handleProfileCommand(args: string[], now: number): Promise<string> {
    if (args.length === 0) {
      const allContacts = await this.repo.listContacts();
      const lines = [
        `*Profil Kontak (${allContacts.length}):*`,
        ...allContacts.map(
          (c) => `• ${c.displayName} (${c.id}): style=\`${c.languageStyle}\`, closeness=\`${c.closeness}\``
        ),
        '',
        'Cara pakai:',
        '• `!profile <nama/id>` — lihat profil kontak',
        `• \`!profile <nama/id> closeness <${CLOSENESS_VALUES.join('|')}>\``,
        `• \`!profile <nama/id> style <${LANGUAGE_STYLE_VALUES.join('|')}>\``,
      ];
      return lines.join('\n');
    }

    if (args.length >= 3) {
      const field = args[args.length - 2]!.toLowerCase();
      const rawValue = args[args.length - 1]!.toLowerCase();

      if (field === 'closeness' || field === 'style') {
        const contactQuery = args.slice(0, -2).join(' ');
        const contact = await this.findContact(contactQuery.toLowerCase());
        if (!contact) {
          return `Kontak "${contactQuery}" tidak ditemukan.`;
        }

        if (field === 'closeness') {
          const parsed = contactClosenessSchema.safeParse(rawValue);
          if (!parsed.success) {
            return `Nilai closeness "${rawValue}" tidak valid. Pilih salah satu: ${CLOSENESS_VALUES.join(', ')}.`;
          }
          const updated = await this.repo.updateContactProfile(
            contact.id,
            { closeness: parsed.data },
            now
          );
          const current = updated ?? { ...contact, closeness: parsed.data };
          return [
            `Profil *${current.displayName}* (${current.id}) diperbarui:`,
            `• closeness: *${current.closeness}*`,
            `• languageStyle: \`${current.languageStyle}\``,
          ].join('\n');
        }

        const parsed = contactLanguageStyleSchema.safeParse(rawValue);
        if (!parsed.success) {
          return `Nilai style "${rawValue}" tidak valid. Pilih salah satu: ${LANGUAGE_STYLE_VALUES.join(', ')}.`;
        }
        const updated = await this.repo.updateContactProfile(
          contact.id,
          { languageStyle: parsed.data },
          now
        );
        const current = updated ?? { ...contact, languageStyle: parsed.data };
        return [
          `Profil *${current.displayName}* (${current.id}) diperbarui:`,
          `• languageStyle: *${current.languageStyle}*`,
          `• closeness: \`${current.closeness}\``,
        ].join('\n');
      }
    }

    if (args.length >= 2) {
      const lastToken = args[args.length - 1]!.toLowerCase();
      if (lastToken === 'closeness') {
        return `Nilai closeness belum diisi. Contoh: \`!profile ${args.slice(0, -1).join(' ')} closeness <${CLOSENESS_VALUES.join('|')}>\``;
      }
      if (lastToken === 'style') {
        return `Nilai style belum diisi. Contoh: \`!profile ${args.slice(0, -1).join(' ')} style <${LANGUAGE_STYLE_VALUES.join('|')}>\``;
      }
    }

    const fullQuery = args.join(' ');
    const contact = await this.findContact(fullQuery.toLowerCase());
    if (contact) {
      return [
        `*Profil ${contact.displayName}* (${contact.id}):`,
        `• languageStyle: \`${contact.languageStyle}\``,
        `• closeness: \`${contact.closeness}\``,
        `Ubah: \`!profile ${contact.id} closeness <${CLOSENESS_VALUES.join('|')}>\` atau \`!profile ${contact.id} style <${LANGUAGE_STYLE_VALUES.join('|')}>\``,
      ].join('\n');
    }

    if (args.length >= 2 && (await this.findContact(args[0]!.toLowerCase()))) {
      return [
        'Format `!profile` tidak valid.',
        `Gunakan: \`!profile <nama/id> closeness <${CLOSENESS_VALUES.join('|')}>\` atau \`!profile <nama/id> style <${LANGUAGE_STYLE_VALUES.join('|')}>\``,
      ].join('\n');
    }

    return `Kontak "${fullQuery}" tidak ditemukan.`;
  }

  private async handlePauseCommand(args: string[], now: number): Promise<string> {
    if (args.length === 0 || args[0]?.toLowerCase() === 'all') {
      const maybeMinutes = args[0]?.toLowerCase() === 'all' ? Number(args[1]) : Number(args[0]);
      if (Number.isFinite(maybeMinutes) && maybeMinutes > 0) {
        const allContacts = await this.repo.listContacts();
        const until = now + maybeMinutes * 60_000;
        for (const c of allContacts) {
          await this.repo.setContactPause(c.id, until, now);
        }
        return `Semua kontak di-pause selama ${maybeMinutes} menit.`;
      }

      await this.setGlobalPaused(true, now);
      return 'agung-twin di-pause secara global. Ketik `!resume` untuk mengaktifkan kembali.';
    }

    const firstArgNum = Number(args[0]);
    if (Number.isFinite(firstArgNum) && firstArgNum > 0) {
      const allContacts = await this.repo.listContacts();
      const until = now + firstArgNum * 60_000;
      for (const c of allContacts) {
        await this.repo.setContactPause(c.id, until, now);
      }
      return `Semua kontak di-pause selama ${firstArgNum} menit.`;
    }

    const targetQuery = args[0]!.toLowerCase();
    const minutes = Number(args[1]) > 0 ? Number(args[1]) : this.defaultAutoPauseMinutes;
    const contact = await this.findContact(targetQuery);
    if (!contact) {
      return `Kontak "${args[0]}" tidak ditemukan.`;
    }

    await this.triggerManualTakeover(contact, minutes, now);
    return `Auto-reply untuk *${contact.displayName}* di-pause ${minutes} menit.`;
  }

  private async handleResumeCommand(args: string[], now: number): Promise<string> {
    if (args.length === 0 || args[0]?.toLowerCase() === 'all') {
      await this.setGlobalPaused(false, now);
      const allContacts = await this.repo.listContacts();
      for (const c of allContacts) {
        if (c.pausedUntil) {
          await this.repo.setContactPause(c.id, null, now);
        }
      }
      return 'agung-twin aktif kembali untuk semua kontak.';
    }

    const contact = await this.findContact(args[0]!.toLowerCase());
    if (!contact) {
      return `Kontak "${args[0]}" tidak ditemukan.`;
    }

    await this.repo.setContactPause(contact.id, null, now);
    await this.setGlobalPaused(false, now);
    return `Auto-reply untuk *${contact.displayName}* aktif kembali.`;
  }

  private async findContact(query: string): Promise<ContactRow | undefined> {
    const allContacts = await this.repo.listContacts();
    return (
      allContacts.find((c) => c.id.toLowerCase() === query) ??
      allContacts.find((c) => c.displayName.toLowerCase() === query) ??
      allContacts.find(
        (c) =>
          c.displayName.toLowerCase().includes(query) ||
          c.externalId.toLowerCase().includes(query)
      )
    );
  }
}
