import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ControlService } from '../src/core/control.js';
import { createDatabase, type DatabaseHandle } from '../src/db/index.js';
import { BotRepository } from '../src/db/repository.js';

describe('ControlService', () => {
  let dbHandle: DatabaseHandle;
  let repo: BotRepository;
  let control: ControlService;

  beforeEach(async () => {
    dbHandle = await createDatabase('file::memory:');
    repo = new BotRepository(dbHandle.db);
    await repo.upsertContact({
      id: 'target-1',
      channel: 'whatsapp',
      externalId: '628111@s.whatsapp.net',
      displayName: 'Rina',
      relationship: 'teman',
      styleNotes: '',
      languageStyle: 'auto',
      closeness: 'normal',
      enabled: true,
    });
    control = new ControlService(repo, 30);
  });

  afterEach(() => {
    dbHandle.close();
  });

  it('handles !pause, !status, and !resume commands', async () => {
    const now = 1_700_000_000_000;
    const contact = (await repo.getContactById('target-1'))!;
    expect(await control.isContactActive(contact, now)).toBe(true);

    const pauseMsg = await control.handleCommand('!pause target-1 15', now);
    expect(pauseMsg).toContain('15 menit');

    const pausedContact = (await repo.getContactById('target-1'))!;
    expect(await control.isContactActive(pausedContact, now + 60_000)).toBe(false);
    expect(await control.isContactActive(pausedContact, now + 16 * 60_000)).toBe(true);

    const statusMsg = await control.handleCommand('!status', now);
    expect(statusMsg).toContain('Rina');

    await control.handleCommand('!pause', now);
    expect(await control.isGlobalPaused()).toBe(true);

    await control.handleCommand('!resume', now);
    expect(await control.isGlobalPaused()).toBe(false);
  });

  it('handles !mode fast|normal|slow, persists to bot_state, and displays in !status & !help', async () => {
    const now = 1_700_000_000_000;

    expect(await control.getLiveResponseMode()).toBeUndefined();
    expect(await control.getResponseMode()).toBe('normal');

    const queryReply = await control.handleCommand('!mode', now);
    expect(queryReply).toContain('normal');
    expect(queryReply).toContain('fast, normal, slow');

    const fastReply = await control.handleCommand('!mode fast', now);
    expect(fastReply).toContain('fast');
    expect(await control.getLiveResponseMode()).toBe('fast');
    expect(await control.getResponseMode()).toBe('fast');

    const statusReply = await control.handleCommand('!status', now);
    expect(statusReply).toContain('Mode respon: fast');

    const helpReply = await control.handleCommand('!help', now);
    expect(helpReply).toContain('!mode [fast|normal|slow]');

    const invalidReply = await control.handleCommand('!mode turbo', now);
    expect(invalidReply).toContain('tidak valid');
    expect(await control.getLiveResponseMode()).toBe('fast');

    const slowReply = await control.handleCommand('!mode slow', now);
    expect(slowReply).toContain('slow');
    expect(await repo.getBotState('response_mode')).toBe('slow');
  });

  it('handles !profile inspection, live updates, multi-word names, validation, and !help listing', async () => {
    const now = 1_700_000_000_000;
    await repo.upsertContact({
      id: 'target-2',
      channel: 'whatsapp',
      externalId: '628222@s.whatsapp.net',
      displayName: 'Budi Santoso',
      relationship: 'teman',
      styleNotes: '',
      languageStyle: 'auto',
      closeness: 'normal',
      enabled: true,
    });

    const helpReply = await control.handleCommand('!help', now);
    expect(helpReply).toContain('!profile');

    const listReply = await control.handleCommand('!profile', now);
    expect(listReply).toContain('Rina (target-1): style=`auto`, closeness=`normal`');
    expect(listReply).toContain('Budi Santoso (target-2): style=`auto`, closeness=`normal`');

    const inspectReply = await control.handleCommand('!profile Rina', now);
    expect(inspectReply).toContain('*Profil Rina* (target-1)');
    expect(inspectReply).toContain('languageStyle: `auto`');
    expect(inspectReply).toContain('closeness: `normal`');

    const updateCloseness = await control.handleCommand('!profile Budi Santoso closeness close', now + 100);
    expect(updateCloseness).toContain('Budi Santoso');
    expect(updateCloseness).toContain('closeness: *close*');
    expect((await repo.getContactById('target-2'))?.closeness).toBe('close');

    const updateStyle = await control.handleCommand('!profile target-1 style local', now + 200);
    expect(updateStyle).toContain('Rina');
    expect(updateStyle).toContain('languageStyle: *local*');
    expect((await repo.getContactById('target-1'))?.languageStyle).toBe('local');

    const invalidCloseness = await control.handleCommand('!profile target-1 closeness bestie', now + 300);
    expect(invalidCloseness).toContain('tidak valid');
    expect((await repo.getContactById('target-1'))?.closeness).toBe('normal');

    const invalidStyle = await control.handleCommand('!profile target-1 style sunda', now + 400);
    expect(invalidStyle).toContain('tidak valid');
    expect((await repo.getContactById('target-1'))?.languageStyle).toBe('local');

    const missingVal = await control.handleCommand('!profile target-1 closeness', now + 500);
    expect(missingVal).toContain('belum diisi');

    const unknownContact = await control.handleCommand('!profile SiapaIni style local', now + 600);
    expect(unknownContact).toContain('tidak ditemukan');

    const badFormat = await control.handleCommand('!profile target-1 foo bar', now + 700);
    expect(badFormat).toContain('Format `!profile` tidak valid');
  });

  it('handles !memories, !remember, and !forget with validation and cross-contact isolation', async () => {
    const now = 1_700_000_000_000;
    await repo.upsertContact({
      id: 'target-2',
      channel: 'whatsapp',
      externalId: '628222@s.whatsapp.net',
      displayName: 'Budi Santoso',
      relationship: 'teman',
      styleNotes: '',
      languageStyle: 'auto',
      closeness: 'normal',
      enabled: true,
    });

    const helpReply = await control.handleCommand('!help', now);
    expect(helpReply).toContain('!memories');
    expect(helpReply).toContain('!remember');
    expect(helpReply).toContain('!forget');

    const emptyOverview = await control.handleCommand('!memories', now);
    expect(emptyOverview).toContain('Rina (target-1): 0 memori');

    const emptyDetail = await control.handleCommand('!memories Rina', now);
    expect(emptyDetail).toContain('Belum ada memori tersimpan');

    // Add memory using multi-word displayName and single-word id
    const addMulti = await control.handleCommand('!remember Budi Santoso Suka kopi tubruk', now);
    expect(addMulti).toContain('Memori disimpan untuk *Budi Santoso*');
    const dupMulti = await control.handleCommand('!remember target-2 suka kopi tubruk', now);
    expect(dupMulti).toContain('sudah ada');

    const addRina = await control.handleCommand('!remember target-1 Alergi kacang', now);
    expect(addRina).toContain('Memori disimpan untuk *Rina*');

    const tooLong = await control.handleCommand(`!remember target-1 ${'a'.repeat(301)}`, now);
    expect(tooLong).toContain('terlalu panjang');

    const budiList = await control.handleCommand('!memories Budi Santoso', now);
    expect(budiList).toContain('Suka kopi tubruk');
    const budiMem = (await repo.getMemories('target-2'))[0]!;
    expect(budiList).toContain(`#${budiMem.id}`);

    // Cross-contact forget must not delete Budi's memory
    const crossForget = await control.handleCommand(`!forget target-1 ${budiMem.id}`, now);
    expect(crossForget).toContain('tidak ditemukan');
    expect(await repo.getMemories('target-2')).toHaveLength(1);

    // Invalid ID format
    const badId = await control.handleCommand('!forget target-2 abc', now);
    expect(badId).toContain('tidak valid');

    // Delete with #id prefix
    const deletedOne = await control.handleCommand(`!forget Budi Santoso #${budiMem.id}`, now);
    expect(deletedOne).toContain(`Memori #${budiMem.id} dihapus`);
    expect(await repo.getMemories('target-2')).toHaveLength(0);

    // Clear all for Rina
    const clearedAll = await control.handleCommand('!forget Rina all', now);
    expect(clearedAll).toContain('Dihapus 1 memori');
    expect(await repo.getMemories('target-1')).toHaveLength(0);
  });
});
