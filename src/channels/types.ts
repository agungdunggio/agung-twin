export type ViewOnceMediaKind = 'image' | 'video' | 'audio' | 'unknown';

export interface MediaAttachment {
  kind: 'image' | 'audio';
  mimeType: string;
  data: Buffer;
  caption?: string;
}

export interface QuotedMessageContext {
  messageId?: string;
  text: string;
  sender?: 'self' | 'contact' | 'unknown';
}

export interface SendTextOptions {
  quotedMessageId?: string;
}

export interface IncomingMessage {
  channel: string;
  chatId: string;
  messageId: string;
  senderName?: string;
  text: string;
  media?: MediaAttachment;
  mediaType?: 'image' | 'audio' | 'sticker' | 'video';
  viewOnceMedia?: ViewOnceMediaKind;
  quoted?: QuotedMessageContext;
  timestamp: number;
  isGroup: boolean;
}

export interface PresenceEvent {
  channel: string;
  chatId: string;
  state: 'composing' | 'recording' | 'paused' | 'available';
}

export interface CallEvent {
  channel: string;
  chatId: string;
  callId: string;
  isVideo: boolean;
}

export interface SelfMessageEvent {
  channel: string;
  chatId: string;
  messageId: string;
  text: string;
  mediaType?: 'image' | 'audio' | 'sticker' | 'video';
  isNoteToSelf: boolean;
}

export interface MessageRevokedEvent {
  channel: string;
  chatId: string;
  revokedMessageId: string;
}

export interface ChannelHandlers {
  onIncomingMessage?: (msg: IncomingMessage) => void | Promise<void>;
  onPresence?: (event: PresenceEvent) => void | Promise<void>;
  onSelfMessage?: (event: SelfMessageEvent) => void | Promise<void>;
  onMessageRevoked?: (event: MessageRevokedEvent) => void | Promise<void>;
  onCall?: (event: CallEvent) => void | Promise<void>;
}

export interface ChannelAdapter {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  markAsRead(chatId: string, messageIds: string[]): Promise<void>;
  setTyping(chatId: string, isTyping: boolean): Promise<void>;
  sendText(chatId: string, text: string, options?: SendTextOptions): Promise<string | undefined>;
  sendOwnerAlert(text: string): Promise<void>;
  setHandlers(handlers: ChannelHandlers): void;
}
