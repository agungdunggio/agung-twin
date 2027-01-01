import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildReplyPrompt } from '../src/ai/prompt-builder.js';
import type { AIProvider, ReplyDecision, ReplyGenerationInput } from '../src/ai/types.js';
import type {
  ChannelAdapter,
  ChannelHandlers,
  IncomingMessage,
  SelfMessageEvent,
} from '../src/channels/types.js';
import type { ContactConfig } from '../src/config/contacts.js';
import type { Env } from '../src/config/env.js';
import { ControlService } from '../src/core/control.js';
import { MessageDebouncer } from '../src/core/debouncer.js';
import { HumanReplySender } from '../src/core/human-sender.js';
import { BotOrchestrator } from '../src/core/orchestrator.js';
import { createDatabase, type DatabaseHandle } from '../src/db/index.js';
import { BotRepository } from '../src/db/repository.js';

const CHAT_A = '628111@s.whatsapp.net';
const CHAT_B = '628222@s.whatsapp.net';

function makeEnv(): Env {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    AI_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-3-flash-preview',
    GEMINI_FALLBACK_MODELS: '',
    GEMINI_SAFETY_THRESHOLD: 'OFF',
    GROQ_MODEL: 'llama-3.3-70b-versatile',
    GROQ_FALLBACK_MODELS: 'llama-3.1-8b-instant',
    OPENROUTER_MODEL: 'openrouter/free',
    OPENROUTER_FALLBACK_MODELS: '',
    DATABASE_URL: 'file::memory:',
    WA_AUTH_DIR: './data/auth',
    PERSONA_PATH: './config/persona.md',
    CONTACTS_PATH: './config/contacts.json',
    STYLE_SAMPLES_DIR: './data/style-samples',
    RESPONSE_MODE: 'normal',
    DEBOUNCE_MS: 5_000,
    DEBOUNCE_MAX_WAIT_MS: 20_000,
    REPLY_DELAY_MIN_MS: 0,
    REPLY_DELAY_MAX_MS: 0,
    AUTO_PAUSE_MINUTES: 10,
    HISTORY_LIMIT: 25,
    TELEGRAM_COMMANDS_ENABLED: true,
  };
}

function makeContactConfigs(): ContactConfig[] {
  return [
    {
      id: 'contact-a',
      channel: 'whatsapp',
      externalId: CHAT_A,
      displayName: 'Budi',
      relationship: 'teman',
      styleNotes: 'santai',
      languageStyle: 'auto',
      closeness: 'normal',
      enabled: true,
      autoPauseMinutes: 10,
    },
    {
      id: 'contact-b',
      channel: 'whatsapp',
      externalId: CHAT_B,
      displayName: 'Rina',
      relationship: 'teman',
      styleNotes: 'santai',
      languageStyle: 'auto',
      closeness: 'normal',
      enabled: true,
      autoPauseMinutes: 10,
    },
  ];
}

function makeIncoming(
  id: string,
  text: string,
  chatId = CHAT_A,
  timestamp = Date.now()
): IncomingMessage {
  return {
    channel: 'whatsapp',
    chatId,
    messageId: id,
    text,
    timestamp,
    isGroup: false,
  };
}

function makeSelfMessage(
  id: string,
  text: string,
  chatId = CHAT_A,
  isNoteToSelf = false
): SelfMessageEvent {
  return {
    channel: 'whatsapp',
    chatId,
    messageId: id,
    text,
    isNoteToSelf,
  };
}

describe('BotOrchestrator post-pause catch-up', () => {
  let dbHandle: DatabaseHandle;
  let repo: BotRepository;
  let control: ControlService;
  let debouncer: MessageDebouncer;
  let orchestrator: BotOrchestrator;
  let handlers: ChannelHandlers;
  let markAsReadCalls: Array<{ chatId: string; ids: string[] }>;
  let setTypingCalls: Array<{ chatId: string; isTyping: boolean }>;
  let sendTextCalls: Array<{ chatId: string; text: string }>;
  let sendTextMock: ReturnType<typeof vi.fn<(chatId: string, text: string, options?: { quotedMessageId?: string }) => Promise<string>>>;
  let ownerAlerts: string[];
  let generateReplyMock: ReturnType<typeof vi.fn<(input: ReplyGenerationInput) => Promise<ReplyDecision>>>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(1_700_000_000_000);

    dbHandle = await createDatabase('file::memory:');
    repo = new BotRepository(dbHandle.db);

    const contactConfigs = makeContactConfigs();
    for (const cfg of contactConfigs) {
      await repo.upsertContact(cfg, Date.now());
    }

    control = new ControlService(repo, 10);
    markAsReadCalls = [];
    setTypingCalls = [];
    sendTextCalls = [];
    sendTextMock = vi.fn(async (chatId: string, text: string) => {
      sendTextCalls.push({ chatId, text });
      return `sent-${sendTextCalls.length}`;
    });
    ownerAlerts = [];
    handlers = {};

    const channel: ChannelAdapter = {
      name: 'whatsapp',
      start: async () => {},
      stop: async () => {},
      markAsRead: async (chatId, ids) => {
        markAsReadCalls.push({ chatId, ids });
      },
      setTyping: async (chatId, isTyping) => {
        setTypingCalls.push({ chatId, isTyping });
      },
      sendText: (chatId, text, options) => sendTextMock(chatId, text, options),
      sendOwnerAlert: async (text) => {
        ownerAlerts.push(text);
      },
      setHandlers: (h) => {
        handlers = h;
      },
    };

    generateReplyMock = vi.fn(async () => ({
      action: 'reply' as const,
      bubbles: ['siap, udah gw cek'],
      newMemories: [],
    }));
    const ai: AIProvider = {
      generateReply: generateReplyMock,
    };

    debouncer = new MessageDebouncer({
      defaultTiming: { debounceMs: 5_000, maxWaitMs: 20_000 },
      onBatchReady: (chatId, batch) => orchestrator.processBatch(chatId, batch),
    });

    const humanSender = new HumanReplySender({
      sleep: async () => {},
      random: () => 0,
    });

    orchestrator = new BotOrchestrator({
      env: makeEnv(),
      logger: pino({ level: 'silent' }),
      repo,
      channel,
      ai,
      control,
      debouncer,
      humanSender,
      contactConfigs,
    });
    orchestrator.register();
  });

  afterEach(() => {
    orchestrator.shutdown();
    dbHandle.close();
    vi.useRealTimers();
  });

  it('triggers catch-up reply after timed pause expires when unanswered user messages arrived during pause', async () => {
    await handlers.onSelfMessage?.(makeSelfMessage('self-1', 'bentar ya gw cek dulu'));

    await handlers.onIncomingMessage?.(makeIncoming('m1', 'bro jadi gimana?', CHAT_A));
    await handlers.onIncomingMessage?.(makeIncoming('m2', 'bisa hari ini ga?', CHAT_A));

    expect(generateReplyMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(generateReplyMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => {
      expect(generateReplyMock).toHaveBeenCalledTimes(1);
      expect(sendTextCalls).toEqual([{ chatId: CHAT_A, text: 'siap, udah gw cek' }]);
    });
    const callArg = generateReplyMock.mock.calls[0]?.[0];
    expect(callArg?.isPostPauseCatchup).toBe(true);
    expect(callArg?.currentBatch.map((m) => m.text)).toEqual([
      'bro jadi gimana?',
      'bisa hari ini ga?',
    ]);

    expect(markAsReadCalls).toEqual([{ chatId: CHAT_A, ids: ['m1', 'm2'] }]);

    const recent = await repo.getRecentMessages('contact-a', 10);
    expect(recent.map((m) => `${m.role}:${m.content}`)).toEqual([
      'owner_manual:bentar ya gw cek dulu',
      'user:bro jadi gimana?',
      'user:bisa hari ini ga?',
      'assistant:siap, udah gw cek',
    ]);
  });

  it('ignores conversation closers on catch-up without sending read receipt, typing, or bubbles', async () => {
    generateReplyMock.mockResolvedValueOnce({
      action: 'ignore',
      bubbles: [],
      newMemories: ['Budi mengkonfirmasi oke'],
    });

    await handlers.onSelfMessage?.(makeSelfMessage('self-1', 'nanti gw kabarin lagi ya'));
    await handlers.onIncomingMessage?.(makeIncoming('m1', 'oke sip makasih', CHAT_A));

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    await vi.waitFor(() => {
      expect(generateReplyMock).toHaveBeenCalledTimes(1);
    });
    expect(generateReplyMock.mock.calls[0]?.[0]?.isPostPauseCatchup).toBe(true);
    expect(markAsReadCalls).toEqual([]);
    expect(setTypingCalls).toEqual([]);
    expect(sendTextCalls).toEqual([]);
    expect(ownerAlerts).toEqual([]);

    const memories = await repo.getMemories('contact-a');
    expect(memories.map((m) => m.fact)).toEqual(['Budi mengkonfirmasi oke']);

    const recent = await repo.getRecentMessages('contact-a', 10);
    expect(recent.map((m) => m.role)).toEqual(['owner_manual', 'user']);
  });

  it('clears prior paused messages and resets timer when owner replies manually again during pause', async () => {
    await handlers.onSelfMessage?.(makeSelfMessage('self-1', 'bentar'));
    await handlers.onIncomingMessage?.(makeIncoming('m1', 'pertanyaan lama', CHAT_A));

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await handlers.onSelfMessage?.(makeSelfMessage('self-2', 'udah gw kirim ya'));

    // At old expiry (+6m), nothing should fire
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(generateReplyMock).not.toHaveBeenCalled();

    // At new expiry (+4m more = 10m from self-2), still nothing because no new user message arrived
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(generateReplyMock).not.toHaveBeenCalled();

    // Now test manual reply resetting queue and catching up only on messages after the 2nd manual reply
    await handlers.onSelfMessage?.(makeSelfMessage('self-3', 'tunggu sebentar'));
    await handlers.onIncomingMessage?.(makeIncoming('m2', 'pesan sebelum balasan ke-4', CHAT_A));
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await handlers.onSelfMessage?.(makeSelfMessage('self-4', 'nih detailnya'));
    await handlers.onIncomingMessage?.(makeIncoming('m3', 'revisi bagian 2 ya?', CHAT_A));

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await vi.waitFor(() => {
      expect(generateReplyMock).toHaveBeenCalledTimes(1);
    });
    expect(generateReplyMock.mock.calls[0]?.[0]?.currentBatch.map((m) => m.text)).toEqual([
      'revisi bagian 2 ya?',
    ]);
  });

  it('cancels all pending catch-up timers and clears queued messages on global !pause', async () => {
    await handlers.onSelfMessage?.(makeSelfMessage('self-1', 'bentar', CHAT_A));
    await handlers.onIncomingMessage?.(makeIncoming('m1', 'jadi ga?', CHAT_A));

    await handlers.onSelfMessage?.(makeSelfMessage('cmd-1', '!pause', CHAT_A, true));
    expect(ownerAlerts[0]).toContain('di-pause secara global');

    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(generateReplyMock).not.toHaveBeenCalled();

    await handlers.onSelfMessage?.(makeSelfMessage('cmd-2', '!resume', CHAT_A, true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(generateReplyMock).not.toHaveBeenCalled();
  });

  it('cancels catch-up only for the resumed contact on targeted !resume', async () => {
    await handlers.onSelfMessage?.(makeSelfMessage('self-a', 'bentar', CHAT_A));
    await handlers.onIncomingMessage?.(makeIncoming('ma', 'halo a?', CHAT_A));

    await handlers.onSelfMessage?.(makeSelfMessage('self-b', 'bentar', CHAT_B));
    await handlers.onIncomingMessage?.(makeIncoming('mb', 'halo b?', CHAT_B));

    await handlers.onSelfMessage?.(makeSelfMessage('cmd-1', '!resume contact-a', CHAT_A, true));

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    await vi.waitFor(() => {
      expect(generateReplyMock).toHaveBeenCalledTimes(1);
    });
    expect(generateReplyMock.mock.calls[0]?.[0]?.contact.id).toBe('contact-b');
    expect(generateReplyMock.mock.calls[0]?.[0]?.currentBatch.map((m) => m.text)).toEqual(['halo b?']);
  });

  it('guards against double-reply when a new message arrives right at expiry before timer callback drains', async () => {
    await handlers.onSelfMessage?.(makeSelfMessage('self-1', 'bentar'));
    await handlers.onIncomingMessage?.(makeIncoming('m1', 'pesan saat pause', CHAT_A));

    // Jump system clock to exact expiry without running pending setTimeout yet
    vi.setSystemTime(1_700_000_000_000 + 10 * 60_000);

    await handlers.onIncomingMessage?.(makeIncoming('m2', 'pesan pas baru aktif', CHAT_A));

    // Advance past both pause timer (0ms remaining) and debouncer (5000ms)
    await vi.advanceTimersByTimeAsync(6_000);

    await vi.waitFor(() => {
      expect(generateReplyMock).toHaveBeenCalledTimes(1);
    });
    expect(generateReplyMock.mock.calls[0]?.[0]?.currentBatch.map((m) => m.text)).toEqual([
      'pesan saat pause',
      'pesan pas baru aktif',
    ]);
    expect(generateReplyMock.mock.calls[0]?.[0]?.isPostPauseCatchup).toBeUndefined();
  });

  it('cancels pending pause-expiry timers on clearTimers() and shutdown()', async () => {
    await handlers.onSelfMessage?.(makeSelfMessage('self-1', 'bentar', CHAT_A));
    await handlers.onIncomingMessage?.(makeIncoming('m1', 'halo?', CHAT_A));

    orchestrator.clearTimers();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(generateReplyMock).not.toHaveBeenCalled();

    await handlers.onSelfMessage?.(makeSelfMessage('self-2', 'bentar lagi', CHAT_A));
    await handlers.onIncomingMessage?.(makeIncoming('m2', 'halo lagi?', CHAT_A));

    orchestrator.shutdown();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(generateReplyMock).not.toHaveBeenCalled();
  });

  it('suppresses quoted replies when batch has a single message even if AI returns replyTo: [1]', async () => {
    generateReplyMock.mockResolvedValueOnce({
      action: 'reply',
      bubbles: ['udah barusan', 'lu sendiri?'],
      replyTo: [1, 1],
      newMemories: [],
    });

    await orchestrator.processBatch(CHAT_A, [makeIncoming('m1', 'udah makan?', CHAT_A)]);

    expect(sendTextMock).toHaveBeenCalledTimes(2);
    expect(sendTextMock).toHaveBeenNthCalledWith(1, CHAT_A, 'udah barusan', undefined);
    expect(sendTextMock).toHaveBeenNthCalledWith(2, CHAT_A, 'lu sendiri?', undefined);

    const recent = await repo.getRecentMessages('contact-a', 10);
    expect(recent.map((m) => `${m.role}:${m.content}`)).toEqual([
      'assistant:udah barusan',
      'assistant:lu sendiri?',
    ]);
  });

  it('preserves 1-based quoted replies when batch has multiple messages', async () => {
    generateReplyMock.mockResolvedValueOnce({
      action: 'reply',
      bubbles: ['udah kok', 'sore kosong'],
      replyTo: [1, 2],
      newMemories: [],
    });

    await orchestrator.processBatch(CHAT_A, [
      makeIncoming('m1', 'udah makan?', CHAT_A),
      makeIncoming('m2', 'nanti sore kosong?', CHAT_A),
    ]);

    expect(sendTextMock).toHaveBeenCalledTimes(2);
    expect(sendTextMock).toHaveBeenNthCalledWith(1, CHAT_A, 'udah kok', {
      quotedMessageId: 'm1',
    });
    expect(sendTextMock).toHaveBeenNthCalledWith(2, CHAT_A, 'sore kosong', {
      quotedMessageId: 'm2',
    });

    const recent = await repo.getRecentMessages('contact-a', 10);
    expect(recent.map((m) => `${m.role}:${m.content}`)).toEqual([
      'assistant:[membalas: "udah makan?"] udah kok',
      'assistant:[membalas: "nanti sore kosong?"] sore kosong',
    ]);
  });

  it('passes persisted contact languageStyle and closeness from SQLite to AI input and buildReplyPrompt', async () => {
    await repo.upsertContact(
      {
        id: 'contact-a',
        channel: 'whatsapp',
        externalId: CHAT_A,
        displayName: 'Budi',
        relationship: 'sahabat',
        styleNotes: 'akrab banget',
        languageStyle: 'local',
        closeness: 'close',
        enabled: true,
        autoPauseMinutes: 10,
      },
      Date.now()
    );

    await orchestrator.processBatch(CHAT_A, [makeIncoming('m1', 'lagi di mana?', CHAT_A)]);

    expect(generateReplyMock).toHaveBeenCalledTimes(1);
    const generationInput = generateReplyMock.mock.calls[0]?.[0];
    expect(generationInput?.contact.languageStyle).toBe('local');
    expect(generationInput?.contact.closeness).toBe('close');

    const { systemInstruction, userText } = buildReplyPrompt(generationInput!);
    expect(systemInstruction).toContain('- Mode bahasa / dialek: local');
    expect(systemInstruction).toContain('- Tingkat kedekatan: close');
    expect(systemInstruction).toContain('Aturan mode bahasa (local)');
    expect(systemInstruction).toContain('Aturan tingkat kedekatan (close)');
    expect(userText).toContain('Catatan batch: hanya ada 1 pesan masuk, jadi `replyTo` WAJIB `null`');
  });

  it('routes escalation alerts through alertNotifier while keeping ! commands in Note-to-Self only', async () => {
    const notifierAlerts: string[] = [];
    const customOrchestrator = new BotOrchestrator({
      env: makeEnv(),
      logger: pino({ level: 'silent' }),
      repo,
      channel: {
        name: 'whatsapp',
        start: async () => {},
        stop: async () => {},
        markAsRead: async () => {},
        setTyping: async () => {},
        sendText: (chatId, text, options) => sendTextMock(chatId, text, options),
        sendOwnerAlert: async (text) => {
          ownerAlerts.push(text);
        },
        setHandlers: (h) => {
          handlers = h;
        },
      },
      ai: {
        generateReply: (input) => generateReplyMock(input),
      },
      control,
      debouncer,
      humanSender: new HumanReplySender(),
      contactConfigs: makeContactConfigs(),
      alertNotifier: {
        notify: async (msg) => {
          notifierAlerts.push(msg);
        },
      },
    });
    customOrchestrator.register();

    await handlers.onSelfMessage?.(makeSelfMessage('cmd-1', '!status', CHAT_A, true));
    expect(ownerAlerts).toHaveLength(1);
    expect(notifierAlerts).toHaveLength(0);

    await handlers.onCall?.({ channel: 'whatsapp', chatId: CHAT_A, isVideo: false });
    expect(notifierAlerts).toHaveLength(1);
    expect(notifierAlerts[0]).toContain('telepon suara');

    generateReplyMock.mockResolvedValueOnce({
      action: 'escalate',
      bubbles: [],
      escalationReason: 'Butuh keputusan langsung',
      newMemories: [],
    });
    await customOrchestrator.processBatch(CHAT_A, [makeIncoming('m-esc', 'pinjem duit dong', CHAT_A)]);
    expect(notifierAlerts).toHaveLength(2);
    expect(notifierAlerts[1]).toContain('Eskalasi dari Budi');

    generateReplyMock.mockResolvedValueOnce({
      action: 'reply_and_escalate',
      bubbles: ['bentar ya'],
      escalationReason: 'Ajak ketemu besok',
      newMemories: [],
    });
    await customOrchestrator.processBatch(CHAT_A, [makeIncoming('m-re', 'besok ketemu?', CHAT_A)]);
    expect(notifierAlerts).toHaveLength(3);
    expect(notifierAlerts[2]).toContain('Info dari Budi');
    expect(ownerAlerts).toHaveLength(1);
  });

  it('applies live !profile updates immediately to subsequent AI replies without restart', async () => {
    await handlers.onSelfMessage?.(makeSelfMessage('p1', '!profile contact-a closeness close', CHAT_A, true));
    await handlers.onSelfMessage?.(makeSelfMessage('p2', '!profile contact-a style local', CHAT_A, true));

    expect(ownerAlerts).toHaveLength(2);
    expect(ownerAlerts[0]).toContain('closeness: *close*');
    expect(ownerAlerts[1]).toContain('languageStyle: *local*');

    await orchestrator.processBatch(CHAT_A, [makeIncoming('m1', 'halo bro', CHAT_A)]);
    expect(generateReplyMock).toHaveBeenCalledTimes(1);
    const generationInput = generateReplyMock.mock.calls[0]?.[0];
    expect(generationInput?.contact.closeness).toBe('close');
    expect(generationInput?.contact.languageStyle).toBe('local');
  });

  it('sends concise AI quota/failure owner alert with 60-minute cooldown', async () => {
    const notifierAlerts: string[] = [];
    const customOrchestrator = new BotOrchestrator({
      env: makeEnv(),
      logger: pino({ level: 'silent' }),
      repo,
      channel: {
        name: 'whatsapp',
        start: async () => {},
        stop: async () => {},
        markAsRead: async () => {},
        setTyping: async () => {},
        sendText: (chatId, text, options) => sendTextMock(chatId, text, options),
        sendOwnerAlert: async (text) => {
          ownerAlerts.push(text);
        },
        setHandlers: (h) => {
          handlers = h;
        },
      },
      ai: {
        generateReply: (input) => generateReplyMock(input),
      },
      control,
      debouncer,
      humanSender: new HumanReplySender(),
      contactConfigs: makeContactConfigs(),
      alertNotifier: {
        notify: async (msg) => {
          notifierAlerts.push(msg);
        },
      },
    });
    customOrchestrator.register();

    generateReplyMock.mockResolvedValue({
      action: 'escalate',
      bubbles: [],
      escalationReason: 'Kuota/rate limit Gemini habis',
      newMemories: [],
      providerFailure: {
        kind: 'quota_exhausted',
        modelsTried: ['gemini-3-flash-preview', 'gemini-3.1-flash-lite'],
        statusCode: 429,
        summary: 'Kuota/rate limit Gemini habis (429 RESOURCE_EXHAUSTED) di semua model.',
      },
    });

    await customOrchestrator.processBatch(CHAT_A, [makeIncoming('m1', 'halo', CHAT_A)]);
    expect(notifierAlerts).toHaveLength(1);
    expect(notifierAlerts[0]).toContain('AI Quota Habis');
    expect(notifierAlerts[0]).toContain('Status: 429');
    expect(notifierAlerts[0]).toContain('Budi');
    expect(notifierAlerts[0]).toContain('60 menit');

    // 10 minutes later: suppressed by 60-minute cooldown
    vi.advanceTimersByTime(10 * 60_000);
    await customOrchestrator.processBatch(CHAT_B, [makeIncoming('m2', 'tes', CHAT_B)]);
    expect(notifierAlerts).toHaveLength(1);

    // 50 more minutes later (60m total): cooldown expired -> sends new alert
    vi.advanceTimersByTime(50 * 60_000);
    await customOrchestrator.processBatch(CHAT_B, [makeIncoming('m3', 'halo lagi', CHAT_B)]);
    expect(notifierAlerts).toHaveLength(2);
    expect(notifierAlerts[1]).toContain('Rina');
  });

  it('triggers manual takeover and persists mediaType for media-only SelfMessageEvent', async () => {
    await handlers.onIncomingMessage?.(makeIncoming('u1', 'halo bro', CHAT_A));
    expect(debouncer.hasPending(CHAT_A)).toBe(true);

    await handlers.onSelfMessage?.({
      channel: 'whatsapp',
      chatId: CHAT_A,
      messageId: 'self-img-1',
      text: '[foto]',
      mediaType: 'image',
      isNoteToSelf: false,
    });

    expect(debouncer.hasPending(CHAT_A)).toBe(false);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(generateReplyMock).not.toHaveBeenCalled();

    const contact = (await repo.getContactByExternalId(CHAT_A))!;
    expect(contact.pausedUntil).toBeGreaterThan(Date.now());

    const history = await repo.getRecentMessages(contact.id, 10);
    const manualMsg = history.find((m) => m.externalMessageId === 'self-img-1');
    expect(manualMsg).toMatchObject({
      role: 'owner_manual',
      content: '[foto]',
      mediaType: 'image',
    });
  });

  it('cancels reply and deletes DB row when sole buffered message is revoked', async () => {
    await handlers.onIncomingMessage?.(makeIncoming('rev-sole', 'pesan typo', CHAT_A));
    expect(debouncer.hasPending(CHAT_A)).toBe(true);

    await handlers.onMessageRevoked?.({
      channel: 'whatsapp',
      chatId: CHAT_A,
      revokedMessageId: 'rev-sole',
    });
    expect(debouncer.hasPending(CHAT_A)).toBe(false);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(generateReplyMock).not.toHaveBeenCalled();

    const contact = (await repo.getContactByExternalId(CHAT_A))!;
    const history = await repo.getRecentMessages(contact.id, 10);
    expect(history).toHaveLength(0);
  });

  it('sends only remaining buffered message and removes revoked row from DB', async () => {
    await handlers.onIncomingMessage?.(makeIncoming('keep-1', 'halo', CHAT_A));
    await handlers.onIncomingMessage?.(makeIncoming('drop-2', 'salah kirim', CHAT_A));

    await handlers.onMessageRevoked?.({
      channel: 'whatsapp',
      chatId: CHAT_A,
      revokedMessageId: 'drop-2',
    });

    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => {
      expect(generateReplyMock).toHaveBeenCalledTimes(1);
    });
    const input = generateReplyMock.mock.calls[0]?.[0];
    expect(input?.currentBatch.map((m) => m.messageId)).toEqual(['keep-1']);
    expect(input?.recentHistory.map((m) => m.externalMessageId)).toEqual(['keep-1']);
  });

  it('executeOwnerCommand cancels pending debouncer and in-flight AI on !pause and syncs !profile', async () => {
    await handlers.onIncomingMessage?.(makeIncoming('u1', 'halo bro', CHAT_A));
    expect(debouncer.hasPending(CHAT_A)).toBe(true);

    const pauseReply = await orchestrator.executeOwnerCommand('!pause');
    expect(pauseReply).toContain('di-pause secara global');
    expect(debouncer.hasPending(CHAT_A)).toBe(false);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(generateReplyMock).not.toHaveBeenCalled();

    await orchestrator.executeOwnerCommand('!resume');
    await orchestrator.executeOwnerCommand('!profile contact-a closeness close');
    await orchestrator.processBatch(CHAT_A, [makeIncoming('u2', 'tes lagi', CHAT_A)]);

    expect(generateReplyMock).toHaveBeenCalledTimes(1);
    expect(generateReplyMock.mock.calls[0]?.[0].contact.closeness).toBe('close');
  });
});
