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
});
