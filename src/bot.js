import { findCommand, registerMany, registerCommand, listCommands } from './commands/index.js';
import * as help from './commands/help.js';
import * as kick from './commands/kick.js';
import * as leavekick from './commands/leavekick.js';
import * as promo from './commands/promo.js';
import * as rank from './commands/rank.js';
import * as spamCmd from './commands/spam.js';
import * as voice from './commands/voice.js';
import { LocoAdmin } from './admin.js';
import { SpamGuard } from './spam.js';
import { ChatStore } from './store.js';
import { disallowedLinks, parseAttachment, parseCommand } from './util.js';

const BUILTIN_MODULES = [help, kick, leavekick, promo, rank, spamCmd, voice];
let builtinsRegistered = false;

/** Registers the standard LOCO command set (!ping, !help, !도배방지, !내풀, ...). */
export function registerBuiltins() {
  if (builtinsRegistered) return listCommands();
  for (const mod of BUILTIN_MODULES) {
    if (Array.isArray(mod.commands)) registerMany(mod.commands);
    else if (mod.command) registerCommand(mod.command);
  }
  builtinsRegistered = true;
  return listCommands();
}

registerBuiltins();

/**
 * Attaches the built-in LOCO bot to a LocoSession (equivalent to the app's
 * default bot): chat ranking counters, spam guard (!도배방지), promo link guard
 * (!홍보방지켜기 ...), admin commands (!내풀, !들낙, !레이드, !보룸...) and the
 * `!` command dispatcher.
 *
 * Every outgoing message goes through session.sendText(), so the safety
 * scheduler applies.
 */
export function attachLocoBot(session, options = {}) {
  const {
    replyToSelf: replyToSelfOption = true,
    allowedChats = null,
    cooldownMs = 1500,
    log = () => {},
    skipAdminCheck = false,
    enabledCommands = null,
    extraCommands = [],
    storeFile = 'data/chats.json',
    store: providedStore,
    admin: providedAdmin,
    userId = null,
  } = options;

  let replyToSelf = replyToSelfOption !== false;
  const shouldReplyToSelf = () => (typeof replyToSelfOption === 'function' ? !!replyToSelfOption() : replyToSelf);

  const store = providedStore ?? new ChatStore(storeFile);
  const selfId = userId !== null && userId !== undefined ? String(userId) : null;
  const admin = providedAdmin ?? new LocoAdmin(session, { log, selfId });
  const spam = new SpamGuard({ windowMs: 10000 });

  const extraByName = new Map();
  for (const cmd of extraCommands) {
    extraByName.set(String(cmd.name).toLowerCase(), cmd);
    for (const alias of cmd.aliases ?? []) extraByName.set(String(alias).toLowerCase(), cmd);
  }
  const lookupCommand = (name) => {
    const key = String(name ?? '').toLowerCase();
    const cmd = extraByName.get(key) ?? findCommand(key);
    if (!cmd) return null;
    if (enabledCommands && !extraByName.has(key) && !enabledCommands.has(cmd.name.toLowerCase())) return null;
    return cmd;
  };

  const commandCooldown = new Map();
  const leaveCooldown = new Map();

  const reply = async (chatId, text) => {
    if (!text) return;
    try {
      await session.sendText(chatId, text);
    } catch (err) {
      log('send failed in ' + chatId + ': ' + err.message);
    }
  };

  const allowed = (chatId) => !allowedChats || allowedChats.size === 0 || allowedChats.has(String(chatId));

  // Spam guard + promo link guard (runs before commands, open chats only).
  async function guard(message) {
    const chatId = String(message.chatId);
    const authorId = String(message.authorId);
    if (selfId && authorId === selfId) return;
    const chat = store.get(chatId);
    if (message.type === 1 && chat.promoGuard?.on) {
      const bad = disallowedLinks(message.text, chat.promoLinks ?? []);
      if (bad.length) {
        try {
          const res = await admin.hideMessage(chatId, message.logId, message.type);
          log(res.ok ? 'promo-hide logId=' + message.logId + ' in ' + chatId : 'promo-hide failed: ' + res.error);
        } catch (err) {
          log('promo-hide error: ' + err.message);
        }
      }
    }
    if (message.type !== 1 || !chat.spamGuard?.on) return;
    const threshold = chat.spamGuard.threshold || 5;
    const { shouldKick } = spam.record(chatId, authorId, message.text, threshold);
    if (!shouldKick) return;
    spam.clear(chatId, authorId, message.text);
    try {
      const res = await admin.kick(chatId, authorId);
      if (res.ok) {
        await reply(chatId, '도배 감지 (' + threshold + '회/10초) · ' + (message.nickname || authorId) + ' 님을 내보냈어요.');
      } else {
        log('spam-kick failed: ' + res.error);
      }
    } catch (err) {
      log('spam-kick error: ' + err.message);
    }
  }

  async function onMessage(raw) {
    if (!allowed(raw.chatId)) return;
    const message = { ...raw };
    if (!message.receivedAt) message.receivedAt = Date.now();
    if (message.raw?.chatLog) {
      const att = message.raw.chatLog.attachment ?? message.raw.chatLog.extra;
      if (typeof att === 'string' || (message.attachment === undefined && att)) {
        message.attachment = parseAttachment(att);
      }
    } else if (typeof message.attachment === 'string') {
      message.attachment = parseAttachment(message.attachment);
    }
    const linkId = message.linkId ?? message.raw?.li;
    if (linkId !== undefined && linkId !== null) {
      try {
        admin.rememberLinkId(message.chatId, linkId);
      } catch {}
    }

    // Chat ranking counters (bot's own messages excluded).
    if (message.type === 1) {
      const authorId = String(message.authorId);
      if (!selfId || authorId !== selfId) {
        store.recordChat(message.chatId, authorId, {
          nick: typeof message.nickname === 'string' ? message.nickname : '',
          at: message.receivedAt,
        });
      }
    }
    if (message.type === 1) await guard(message);
    if (message.type !== 1) return;

    const parsed = parseCommand(message.text);
    if (!parsed) return;
    const cmd = lookupCommand(parsed.name);
    if (!cmd) return;

    const chatId = String(message.chatId);
    const authorId = String(message.authorId);
    if (!shouldReplyToSelf() && selfId && authorId === selfId) return;

    const now = Date.now();
    if (now - (commandCooldown.get(chatId) ?? 0) < cooldownMs) return;
    commandCooldown.set(chatId, now);

    if (cmd.admin && !skipAdminCheck) {
      let ok = false;
      try {
        ok = await admin.isAdmin(chatId, message.authorId);
      } catch (err) {
        log('admin check failed: ' + err.message);
      }
      if (!ok) {
        await reply(chatId, '방장·부방장만 쓸 수 있는 명령어예요.');
        return;
      }
    }

    const ctx = {
      chat: chatId,
      args: parsed.args,
      rest: parsed.rest,
      message,
      store,
      admin,
      session,
      selfId,
      receivedAt: message.receivedAt,
      log,
    };
    try {
      const out = await cmd.handler(ctx);
      if (out?.reply) {
        await reply(chatId, out.reply);
        log('cmd !' + cmd.name + ' in ' + chatId + ' by ' + authorId);
      }
    } catch (err) {
      log('cmd !' + cmd.name + ' error: ' + err.message);
      await reply(chatId, '명령 처리 중 오류: ' + err.message);
    }
  }

  async function onJoin(ev) {
    const chatId = String(ev.chatId);
    if (!allowed(chatId)) return;
    if (!store.get(chatId).raid?.on) return;
    const userId = String(ev.userId);
    if (selfId && userId === selfId) return;
    try {
      const res = await admin.kickUnban(chatId, userId);
      if (res.ok) await reply(chatId, '레이드 · 입장한 ' + userId + ' 님을 내풀했어요.');
      else log('raid kickUnban failed: ' + res.error);
    } catch (err) {
      log('raid error: ' + err.message);
    }
  }

  function onLeave(ev) {
    const chatId = String(ev.chatId);
    if (!allowed(chatId)) return;
    const userId = String(ev.userId ?? '');
    if (!userId) return;
    if (selfId && userId === selfId) return;
    const key = chatId + ':' + userId;
    const now = Date.now();
    if (now - (leaveCooldown.get(key) ?? 0) < 5000) return;
    leaveCooldown.set(key, now);
    store.setLastLeaver(chatId, {
      userId,
      nick: typeof ev.nick === 'string' ? ev.nick : '',
      leftAt: now,
    });
    log('leave tracked chat=' + chatId + ' user=' + userId + ' nick=' + (ev.nick || ''));
  }

  const onMessageSafe = (raw) => onMessage(raw).catch((err) => log('onMessage: ' + err.message));
  const onJoinSafe = (ev) => onJoin(ev).catch((err) => log('onJoin: ' + err.message));
  const onLeaveSafe = (ev) => {
    try {
      onLeave(ev);
    } catch (err) {
      log('onLeave: ' + err.message);
    }
  };
  const onPush = (push) => {
    const method = push?.method;
    if (method === 'DELMEM' || method === 'SETMEMTYPE' || method === 'NEWMEM') {
      const chatId = push.body?.chatId ?? push.body?.c;
      if (chatId !== undefined) admin.invalidate?.(chatId);
    }
  };

  session.on('message', onMessageSafe);
  session.on('member_joined', onJoinSafe);
  session.on('member_left', onLeaveSafe);
  session.on('push', onPush);

  // Voice rooms: keep the signal alive every 20s and auto-close after 48h.
  const voiceTimer = setInterval(() => {
    const now = Date.now();
    for (const chatId of store.allChatIds()) {
      const room = store.get(chatId).voiceRoom;
      if (!room?.liveId) continue;
      if (room.endsAt && room.endsAt <= now) {
        admin.stopVoiceRoom(chatId, { liveId: room.liveId })
          .then(() => {
            store.update(chatId, (entry) => {
              entry.voiceRoom = null;
            });
            return reply(chatId, '보이스룸 "' + room.title + '" 48시간이 지나 종료했어요.');
          })
          .catch(() => {});
        continue;
      }
      const tick = (Number(room.tick) || 0) + 1;
      admin.sendVoiceHeartbeat(chatId, room.liveId, tick)
        .then((res) => {
          if (res.ok) {
            store.update(chatId, (entry) => {
              if (entry.voiceRoom?.liveId === room.liveId) entry.voiceRoom.tick = tick;
            });
          } else {
            log('VRHEARTBEAT failed chat=' + chatId + ' status=' + res.status + ': ' + (res.error || ''));
          }
        })
        .catch((err) => log('VRHEARTBEAT error chat=' + chatId + ': ' + err.message));
    }
  }, voice.VR_HEARTBEAT_MS);
  voiceTimer.unref?.();

  return {
    store,
    admin,
    spam,
    setReplyToSelf: (on) => {
      replyToSelf = !!on;
    },
    stop: () => {
      clearInterval(voiceTimer);
      session.removeListener('message', onMessageSafe);
      session.removeListener('member_joined', onJoinSafe);
      session.removeListener('member_left', onLeaveSafe);
      session.removeListener('push', onPush);
      store.flush?.();
    },
  };
}

export { findCommand, listCommands, LocoAdmin };
