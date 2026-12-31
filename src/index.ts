import { HarmBlockThreshold } from '@google/genai';
import { GeminiProvider } from './ai/gemini-provider.js';
import { WhatsAppAdapter } from './channels/whatsapp/client.js';
import { loadContactsConfig } from './config/contacts.js';
import { loadEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import { ControlService } from './core/control.js';
import { MessageDebouncer } from './core/debouncer.js';
import { HumanReplySender } from './core/human-sender.js';
import { BotOrchestrator } from './core/orchestrator.js';
import { createDatabase } from './db/index.js';
import { BotRepository, syncContactsOnStartup } from './db/repository.js';
import { TelegramCommandPoller } from './notifications/telegram-commands.js';
import {
  CompositeOwnerAlertNotifier,
  TelegramAlertNotifier,
  type AlertSink,
} from './notifications/telegram.js';

async function main(): Promise<void> {
  const env = loadEnv({ requireAiKey: true });
  const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV === 'development');

  const contactConfigs = await loadContactsConfig(env.CONTACTS_PATH);
  const dbHandle = await createDatabase(env.DATABASE_URL);
  const repo = new BotRepository(dbHandle.db);

  const hydratedContactConfigs = await syncContactsOnStartup(repo, contactConfigs);

  const ai = new GeminiProvider({
    apiKey: env.GEMINI_API_KEY!,
    model: env.GEMINI_MODEL,
    fallbackModels: env.GEMINI_FALLBACK_MODELS.split(',')
      .map((m) => m.trim())
      .filter(Boolean),
    safetyThreshold: HarmBlockThreshold[env.GEMINI_SAFETY_THRESHOLD],
    logger,
  });

  const control = new ControlService(repo, env.AUTO_PAUSE_MINUTES, env.RESPONSE_MODE);
  const humanSender = new HumanReplySender();

  const watchJids = contactConfigs
    .filter((c) => c.enabled && c.channel === 'whatsapp')
    .map((c) => c.externalId);

  const channel = new WhatsAppAdapter({
    authDir: env.WA_AUTH_DIR,
    watchJids,
    logger,
  });

  let orchestrator!: BotOrchestrator;

  const alertSinks: AlertSink[] = [
    {
      name: 'whatsapp-note-to-self',
      notifier: { notify: (text) => channel.sendOwnerAlert(text) },
    },
  ];
  let telegramNotifier: TelegramAlertNotifier | undefined;
  let telegramPoller: TelegramCommandPoller | undefined;
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    telegramNotifier = new TelegramAlertNotifier({
      botToken: env.TELEGRAM_BOT_TOKEN,
      chatId: env.TELEGRAM_CHAT_ID,
      logger,
    });
    alertSinks.push({
      name: 'telegram',
      notifier: telegramNotifier,
    });
    logger.info('Telegram owner alert notifier enabled');
  }
  const alertNotifier = new CompositeOwnerAlertNotifier(alertSinks, logger);

  const debouncer = new MessageDebouncer({
    defaultTiming: {
      debounceMs: env.DEBOUNCE_MS,
      maxWaitMs: env.DEBOUNCE_MAX_WAIT_MS,
    },
    onBatchReady: (chatId, batch) => orchestrator.processBatch(chatId, batch),
    onError: (err, chatId) => {
      logger.error({ err, chatId }, 'Error processing debounced message batch');
    },
  });

  orchestrator = new BotOrchestrator({
    env,
    logger,
    repo,
    channel,
    ai,
    control,
    debouncer,
    humanSender,
    contactConfigs: hydratedContactConfigs,
    alertNotifier,
  });

  orchestrator.register();
  if (telegramNotifier && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID && env.TELEGRAM_COMMANDS_ENABLED) {
    telegramPoller = new TelegramCommandPoller({
      botToken: env.TELEGRAM_BOT_TOKEN,
      allowedChatId: env.TELEGRAM_CHAT_ID,
      logger,
      onCommand: (cmd) => orchestrator.executeOwnerCommand(cmd),
      sendReply: (text) => telegramNotifier!.notify(text),
    });
    telegramPoller.start();
    logger.info('Telegram 2-way remote command poller enabled');
  }
  await channel.start();

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down agung-twin...');
    if (telegramPoller) {
      await telegramPoller.stop();
    }
    orchestrator.shutdown();
    await channel.stop();
    dbHandle.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal error starting agung-twin:', err);
  process.exit(1);
});
