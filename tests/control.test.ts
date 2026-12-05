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
});
