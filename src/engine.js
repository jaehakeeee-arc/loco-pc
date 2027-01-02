import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { Long } from 'bson';
import { parseAttachment, parseMentions, buildCardAttachment } from './util.js';

const nodeRequire = createRequire(import.meta.url);
const ALLOWED_MODULES = new Set([
  'fs', 'path', 'crypto', 'util', 'events', 'os', 'url', 'querystring',
  'buffer', 'string_decoder', 'zlib', 'http', 'https', 'timers',
]);
const EVENTS = ['onMessage', 'onJoin', 'onLeave', 'onStart', 'onStop', 'response'];

/**
 * Runs user scripts (examples/ping.js, examples/admin.js, ...) inside a vm
 * sandbox. Each script can export onMessage / onJoin / onLeave / onStart /
 * onStop / response and uses the injected globals:
 *
 *   console, Log, bot, DataBase, module/exports, require(node:builtins)
 *
 * bot.send(chatId, text) always goes through LocoSession.sendText(), so the
 * safety scheduler (typing delay, rate limits, duplicate suppression) applies
 * to every script.
 */
export class ScriptEngine {
  constructor(dataDir, log = () => {}) {
    this.dir = path.join(dataDir, 'scripts');
    this.dbDir = path.join(dataDir, 'script-data');
    this.metaFile = path.join(dataDir, 'scripts.json');
    this.log = log;

    fs.mkdirSync(this.dir, { recursive: true });
    fs.mkdirSync(this.dbDir, { recursive: true });

    this.meta = this.#readJson(this.metaFile, {});
    this.loaded = new Map();
    this.api = null;
    this.running = false;
    this.replyToSelf = true;
  }

  #readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  #saveMeta() {
    fs.writeFileSync(this.metaFile, JSON.stringify(this.meta, null, 2));
  }

  #file(name) {
    if (!/^[\w가-힣.\- ]+\.js$/.test(name)) {
      throw new Error('파일 이름은 영문/한글/숫자 + .js');
    }
    return path.join(this.dir, name);
  }

  metaOf(name) {
    return (this.meta[name] ||= {
      enabled: true,
      roomFilterEnabled: false,
      allowedChatIds: [],
    });
  }

  list() {
    return fs.readdirSync(this.dir)
      .filter((name) => name.endsWith('.js'))
      .sort()
      .map((name) => {
        const entry = this.loaded.get(name);
        return {
          name,
          ...this.metaOf(name),
          loaded: !!entry,
          error: entry?.error ?? null,
        };
      });
  }

  read(name) {
    return fs.readFileSync(this.#file(name), 'utf8');
  }

  write(name, code) {
    fs.writeFileSync(this.#file(name), code);
    this.metaOf(name);
    this.#saveMeta();
    return this.compile(name);
  }

  remove(name) {
    this.unload(name);
    fs.rmSync(this.#file(name), { force: true });
    delete this.meta[name];
    this.#saveMeta();
  }

  setMeta(name, patch = {}) {
    const meta = this.metaOf(name);
    if ('enabled' in patch) meta.enabled = !!patch.enabled;
    if ('roomFilterEnabled' in patch) meta.roomFilterEnabled = !!patch.roomFilterEnabled;
    if ('allowedChatIds' in patch) {
      meta.allowedChatIds = (patch.allowedChatIds || []).map(String).filter(Boolean);
    }
    this.#saveMeta();
    if (!meta.enabled) this.unload(name);
    else if (!this.loaded.has(name)) this.compile(name);
    return meta;
  }

  #database(name) {
    const file = path.join(this.dbDir, name.replace(/\.js$/, '.json'));
    let data = this.#readJson(file, {});
    const flush = () => fs.writeFileSync(file, JSON.stringify(data));
    return {
      get: (key, fallback = null) => (key in data ? data[key] : fallback),
      set: (key, value) => {
        data[key] = value;
        flush();
        return value;
      },
      remove: (key) => {
        delete data[key];
        flush();
      },
      keys: () => Object.keys(data),
      all: () => ({ ...data }),
      clear: () => {
        data = {};
        flush();
      },
    };
  }

  compile(name) {
    this.unload(name);
    const meta = this.metaOf(name);
    if (!meta.enabled) return { ok: true, skipped: true };

    const prefix = '[' + name + ']';
    const scriptLog = (...args) =>
      this.log(prefix + ' ' + args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' '));

    const moduleObj = { exports: {} };
    const sandbox = {
      console: {
        log: scriptLog,
        info: scriptLog,
        warn: scriptLog,
        error: (...args) => scriptLog('ERROR', ...args),
      },
      Log: {
        i: scriptLog,
        d: scriptLog,
        e: (...args) => scriptLog('ERROR', ...args),
      },
      bot: this.#botApi(),
      DataBase: this.#database(name),
      module: moduleObj,
      exports: moduleObj.exports,
      require: (id) => {
        const bare = id.replace(/^node:/, '');
        if (!ALLOWED_MODULES.has(bare)) throw new Error("require('" + id + "') 는 허용 안 됨");
        return nodeRequire('node:' + bare);
      },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      Buffer,
      URL,
      TextEncoder,
      TextDecoder,
      fetch: globalThis.fetch,
      AbortController,
    };
    sandbox.globalThis = sandbox;

    const timers = new Set();
    sandbox.setInterval = (fn, ms, ...args) => {
      const timer = setInterval(() => this.#guard(name, fn, args), ms, ...args);
      timers.add(timer);
      return timer;
    };
    sandbox.setTimeout = (fn, ms, ...args) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        this.#guard(name, fn, args);
      }, ms);
      timers.add(timer);
      return timer;
    };

    const entry = { name, sandbox, timers, handlers: {}, error: null };
    try {
      const context = vm.createContext(sandbox);
      new vm.Script(this.read(name), { filename: name }).runInContext(context, { timeout: 2000 });
      for (const event of EVENTS) {
        const handler = typeof moduleObj.exports[event] === 'function'
          ? moduleObj.exports[event]
          : sandbox[event];
        if (typeof handler === 'function') entry.handlers[event] = handler;
      }
      this.loaded.set(name, entry);
      scriptLog('컴파일 완료 (' + (Object.keys(entry.handlers).join(', ') || '핸들러 없음') + ')');
      if (this.running) this.#call(entry, 'onStart', []);
      return { ok: true };
    } catch (err) {
      entry.error = err.name + ': ' + err.message;
      this.loaded.set(name, entry);
      scriptLog('ERROR 컴파일 오류', entry.error);
      return { ok: false, error: entry.error };
    }
  }

  unload(name) {
    const entry = this.loaded.get(name);
    if (!entry) return;
    if (this.running && !entry.error) this.#call(entry, 'onStop', []);
    for (const timer of entry.timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    this.loaded.delete(name);
  }

  reloadAll() {
    for (const script of this.list()) {
      if (script.enabled) this.compile(script.name);
      else this.unload(script.name);
    }
    return this.list();
  }

  #guard(name, fn, args) {
    const describe = (err) => String(err?.stack || err).split('\n').slice(0, 2).join(' ');
    try {
      const result = fn(...args);
      if (result?.catch) {
        result.catch((err) => this.log('[' + name + '] ERROR ' + describe(err)));
      }
    } catch (err) {
      this.log('[' + name + '] ERROR ' + describe(err));
    }
  }

  #call(entry, event, args) {
    const handler = entry.handlers[event];
    if (handler) this.#guard(entry.name, handler, args);
  }

  #allowed(entry, chatId) {
    const meta = this.metaOf(entry.name);
    return (
      !meta.roomFilterEnabled ||
      !meta.allowedChatIds.length ||
      meta.allowedChatIds.includes(String(chatId))
    );
  }

  dispatch(event, chatId, buildArgs) {
    let count = 0;
    for (const entry of this.loaded.values()) {
      if (entry.error || !entry.handlers[event]) continue;
      if (chatId != null && !this.#allowed(entry, chatId)) continue;
      this.#call(entry, event, buildArgs());
      count++;
    }
    return count;
  }

  attach(session, admin, selfId, { replyToSelf = true } = {}) {
    this.api = { session, admin, selfId };
    this.running = true;
    this.replyToSelf = replyToSelf !== false;

    const roomNames = new Map();
    const resolveRoomName = async (rawChatId) => {
      const chatId = String(rawChatId);
      if (roomNames.has(chatId)) return roomNames.get(chatId);
      const room = session.rooms?.get?.(chatId);
      const isPlaceholder = (name) => !name || /^(오픈채팅|채팅방|1:1채팅) \(/.test(name);
      if (room?.name && !isPlaceholder(room.name)) {
        roomNames.set(chatId, room.name);
        return room.name;
      }

      const lookup = (async () => {
        let name = chatId;
        try {
          const res = await admin.request('CHATINFO', { chatId: Long.fromString(chatId) });
          const info = res?.body?.chatInfo ?? {};
          let title = info.meta?.find?.((m) => m.type === 3)?.content;
          if (typeof title === 'string' && title.startsWith('{')) {
            try {
              title = JSON.parse(title).text || title;
            } catch {}
          }
          name =
            title ||
            info.openLink?.ln ||
            info.displayMembers?.map((m) => m.nickName).filter(Boolean).join(', ') ||
            room?.name ||
            chatId;
          try {
            const base = session.rooms?.get?.(chatId) || { chatId, isOpenChat: false };
            session.rooms?.set?.(chatId, {
              ...base,
              chatId,
              name,
              isOpenChat: base.isOpenChat || !!info.li || !!info.openLink,
            });
          } catch {}
        } catch {}
        roomNames.set(chatId, name);
        return name;
      })();
      return Promise.race([
        lookup,
        new Promise((resolve) => setTimeout(() => resolve(room?.name || chatId), 1500)),
      ]);
    };

    const botApi = () => this.#botApi();
    const recentSelf = [];
    const rememberSelf = (chatId, text) => {
      recentSelf.push({ key: chatId + '\n' + text, at: Date.now() });
      if (recentSelf.length > 50) recentSelf.shift();
    };
    const isRecentSelf = (chatId, text) => {
      const key = chatId + '\n' + text;
      const now = Date.now();
      return recentSelf.some((item) => item.key === key && now - item.at < 15000);
    };

    this.sendLogged = async (rawChatId, rawText, label = '') => {
      const chatId = String(rawChatId);
      const text = String(rawText);
      if (!this.api) {
        this.log('ERROR 답장 전송 실패: 카톡 연결 안 됨');
        throw new Error('카톡이 연결돼 있지 않아요');
      }
      rememberSelf(chatId, text);
      try {
        const result = await this.api.session.sendText(chatId, text);
        this.log('답장 전송 성공' + (label ? ' ' + label : '') + ' [' + chatId + '] ' + text.slice(0, 40));
        return result;
      } catch (err) {
        this.log('ERROR 답장 전송 실패' + (label ? ' ' + label : '') + ' [' + chatId + ']: ' + err.message);
        throw err;
      }
    };

    this.sendAttachmentLogged = async (rawChatId, attachment, rawText = '', label = '') => {
      const chatId = String(rawChatId);
      const text = String(rawText ?? '');
      if (!this.api) {
        this.log('ERROR 첨부 전송 실패: 카톡 연결 안 됨');
        throw new Error('카톡이 연결돼 있지 않아요');
      }
      rememberSelf(chatId, text);
      try {
        const result = await this.api.session.sendAttachment(chatId, attachment, text);
        this.log('답장 전송 성공' + (label ? ' ' + label : '') + ' [첨부] [' + chatId + '] ' + text.slice(0, 40));
        return result;
      } catch (err) {
        this.log('ERROR 첨부 전송 실패' + (label ? ' ' + label : '') + ' [' + chatId + ']: ' + err.message);
        throw err;
      }
    };

    session.on('message', async (raw) => {
      try {
        const chatId = String(raw.chatId);
        const text = raw.text ?? '';
        const isMine = !!selfId && String(raw.authorId) === selfId;
        if (isMine && isRecentSelf(chatId, text)) return;
        if (isMine && !this.replyToSelf) return;

        const roomName = await resolveRoomName(chatId);
        let attachment = null;
        try {
          attachment = parseAttachment(raw.attachment);
        } catch {}
        let mentions = [];
        try {
          mentions = parseMentions(raw.attachment);
        } catch {}

        const message = {
          content: text,
          room: roomName,
          chatId,
          logId: String(raw.logId),
          type: raw.type,
          sender: {
            name: raw.nickname ?? '',
            userId: String(raw.authorId),
          },
          isMine,
          isOpenChat: raw.linkId != null,
          isGroupChat: true,
          isMention: !!selfId && mentions.includes(selfId),
          mentions,
          attachment,
          receivedAt: raw.receivedAt,
          reply: (replyText) => this.sendLogged(chatId, replyText).catch(() => false),
          replyAttachment: (attachment, replyText = '') =>
            this.sendAttachmentLogged(chatId, attachment, replyText).catch(() => false),
          replyButton: (opts = {}) =>
            this.sendAttachmentLogged(chatId, opts.attachment || buildCardAttachment(opts), opts.text ?? '').catch(() => false),
          hide: () => admin.hideMessage(chatId, raw.logId, raw.type),
        };

        this.dispatch('onMessage', chatId, () => [message]);

        const compatReply = {
          reply: (replyText, overrideChatId) =>
            overrideChatId === undefined
              ? message.reply(replyText)
              : botApi().send(replyText, overrideChatId),
        };
        this.dispatch('response', chatId, () => [
          roomName,
          text,
          message.sender.name,
          message.isOpenChat,
          compatReply,
          message,
        ]);
      } catch (err) {
        this.log('ERROR 메시지 처리: ' + err.message);
      }
    });

    session.on('member_joined', async (ev) => {
      const chatId = String(ev.chatId);
      const roomName = await resolveRoomName(chatId);
      this.dispatch('onJoin', chatId, () => [
        { chatId, room: roomName, userId: String(ev.userId) },
      ]);
    });

    session.on('member_left', async (ev) => {
      const chatId = String(ev.chatId);
      const roomName = await resolveRoomName(chatId);
      this.dispatch('onLeave', chatId, () => [
        { chatId, room: roomName, userId: String(ev.userId), name: ev.nick ?? '' },
      ]);
    });

    for (const entry of this.loaded.values()) {
      if (!entry.error) this.#call(entry, 'onStart', []);
    }
  }

  detach() {
    if (!this.running) return;
    for (const entry of this.loaded.values()) {
      if (!entry.error) this.#call(entry, 'onStop', []);
    }
    this.running = false;
    this.api = null;
  }

  #botApi() {
    const requireApi = () => {
      if (!this.api) throw new Error('카톡이 연결돼 있지 않아요');
      return this.api;
    };
    return {
      isConnected: () => !!this.api,
      myUserId: () => this.api?.selfId ?? null,
      send: (chatId, text) => {
        requireApi();
        return this.sendLogged(chatId, text, 'bot.send');
      },
      sendAttachment: (chatId, attachment, text = '') => {
        requireApi();
        return this.sendAttachmentLogged(chatId, attachment, text, 'bot.sendAttachment');
      },
      sendButton: (chatId, opts = {}) => {
        requireApi();
        return this.sendAttachmentLogged(chatId, opts.attachment || buildCardAttachment(opts), opts.text ?? '', 'bot.sendButton');
      },
      buildCard: (opts = {}) => buildCardAttachment(opts),
      kick: (chatId, userId) => requireApi().admin.kick(String(chatId), String(userId)),
      unban: (chatId, userId) => requireApi().admin.unban(String(chatId), String(userId)),
      kickUnban: (chatId, userId) => requireApi().admin.kickUnban(String(chatId), String(userId)),
      deleteMessage: (chatId, logId, type = 1) =>
        requireApi().admin.hideMessage(String(chatId), BigInt(logId), type),
      getMembers: async (chatId) =>
        [...(await requireApi().admin.refreshMembers(String(chatId))).entries()].map(([userId, m]) => ({
          userId,
          name: m.nick,
          perm: m.perm,
        })),
      isAdmin: (chatId, userId) => requireApi().admin.isAdmin(String(chatId), String(userId)),
      request: (method, body) => requireApi().admin.request(method, body),
      log: (...args) => this.log(args.join(' ')),
    };
  }
}

function safeJson(value) {
  try {
    return JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? String(v) : v));
  } catch {
    return String(value);
  }
}
