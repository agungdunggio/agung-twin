import type { BotRepository } from '../db/repository.js';
import type { ContactRow } from '../db/schema.js';

const GLOBAL_PAUSE_KEY = 'global_paused';

export class ControlService {
  constructor(
    private readonly repo: BotRepository,
    private readonly defaultAutoPauseMinutes: number
  ) {}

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
        '• `!status` — cek status bot & daftar kontak',
        '• `!pause [menit]` — pause semua auto-reply (atau `!pause <nama/id> [menit]`)',
        '• `!resume` — aktifkan lagi semua (atau `!resume <nama/id>`)',
        '• `!help` — tampilkan bantuan ini',
      ].join('\n');
    }

    if (cmd === '!status') {
      const globalPaused = await this.isGlobalPaused();
      const allContacts = await this.repo.listContacts();
      const lines = [
        `*Status agung-twin:* ${globalPaused ? 'PAUSED (global)' : 'AKTIF'}`,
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

    if (cmd === '!pause') {
      return this.handlePauseCommand(parts.slice(1), now);
    }

    if (cmd === '!resume') {
      return this.handleResumeCommand(parts.slice(1), now);
    }

    return 'Command tidak dikenal. Ketik `!help` untuk melihat daftar command.';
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
    return allContacts.find(
      (c) =>
        c.id.toLowerCase() === query ||
        c.displayName.toLowerCase().includes(query) ||
        c.externalId.toLowerCase().includes(query)
    );
  }
}
