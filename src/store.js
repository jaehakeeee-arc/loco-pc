import fs from 'node:fs';
import path from 'node:path';

/** YYYY-MM-DD in KST (Asia/Seoul) for daily chat rankings. */
export function kstDayKey(ts = Date.now()) {
  return new Date(Number(ts) + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

const DEFAULT_CHAT = () => ({
  spamGuard: { on: false, threshold: 5 },
  raid: { on: false },
  promoGuard: { on: false },
  promoLinks: [],
  voiceRoom: null,
  lastLeaver: null,
  chatCounts: {},
  dailyCounts: {},
  dailyDay: null,
  nicknames: {},
});

const SAVE_DEBOUNCE_MS = 2000;

/**
 * Per-room state for the built-in bot: guard toggles, allowed promo links,
 * voice room, last leaver and chat counters. Persisted as one JSON file.
 */
export class ChatStore {
  constructor(file, { debounceMs = SAVE_DEBOUNCE_MS, now = Date.now } = {}) {
    this.file = file;
    this.data = { chats: {} };
    this.debounceMs = debounceMs;
    this.now = now;
    this._timer = null;
    this._dirty = false;
    this.#load();
  }

  #load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.chats && typeof parsed.chats === 'object') {
        this.data = parsed;
      }
    } catch {
      this.data = { chats: {} };
    }
  }

  save() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._dirty = false;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try {
      fs.chmodSync(this.file, 0o600);
    } catch {}
  }

  saveSoon() {
    this._dirty = true;
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      if (this._dirty) this.save();
    }, this.debounceMs);
    this._timer.unref?.();
  }

  flush() {
    if (this._dirty || this._timer) this.save();
  }

  get(chatId) {
    const key = String(chatId);
    if (!this.data.chats[key]) this.data.chats[key] = DEFAULT_CHAT();
    const entry = this.data.chats[key];
    const defaults = DEFAULT_CHAT();
    for (const field of Object.keys(defaults)) {
      if (entry[field] === undefined) entry[field] = defaults[field];
    }
    if (!entry.spamGuard || typeof entry.spamGuard !== 'object') entry.spamGuard = defaults.spamGuard;
    if (!entry.raid || typeof entry.raid !== 'object') entry.raid = defaults.raid;
    if (!entry.promoGuard || typeof entry.promoGuard !== 'object') entry.promoGuard = defaults.promoGuard;
    if (!Array.isArray(entry.promoLinks)) entry.promoLinks = [];
    if (!entry.chatCounts || typeof entry.chatCounts !== 'object') entry.chatCounts = {};
    if (!entry.dailyCounts || typeof entry.dailyCounts !== 'object') entry.dailyCounts = {};
    if (!entry.nicknames || typeof entry.nicknames !== 'object') entry.nicknames = {};
    if (entry.lastLeaver === undefined) entry.lastLeaver = null;
    return entry;
  }

  update(chatId, mutate) {
    const entry = this.get(chatId);
    mutate(entry);
    this.save();
    return entry;
  }

  setLastLeaver(chatId, { userId, nick = '', leftAt } = {}) {
    const id = String(userId ?? '');
    if (!id) return null;
    return this.update(chatId, (entry) => {
      entry.lastLeaver = {
        userId: id,
        nick: typeof nick === 'string' ? nick : '',
        leftAt: Number(leftAt) || this.now(),
      };
      if (entry.lastLeaver.nick) entry.nicknames[id] = entry.lastLeaver.nick;
    }).lastLeaver;
  }

  getLastLeaver(chatId) {
    return this.get(chatId).lastLeaver ?? null;
  }

  clearLastLeaver(chatId) {
    return this.update(chatId, (entry) => {
      entry.lastLeaver = null;
    });
  }

  #rollDaily(entry, ts = this.now()) {
    const day = kstDayKey(ts);
    if (entry.dailyDay !== day) {
      entry.dailyDay = day;
      entry.dailyCounts = {};
    }
    return day;
  }

  recordChat(chatId, userId, { nick, at } = {}) {
    const uid = String(userId ?? '');
    if (!uid) return;
    const entry = this.get(chatId);
    const ts = at ?? this.now();
    this.#rollDaily(entry, ts);
    entry.chatCounts[uid] = (entry.chatCounts[uid] ?? 0) + 1;
    entry.dailyCounts[uid] = (entry.dailyCounts[uid] ?? 0) + 1;
    if (typeof nick === 'string' && nick) entry.nicknames[uid] = nick;
    this.saveSoon();
  }

  ranking(chatId, scope = 'lifetime', { excludeIds = [], limit = 10, at } = {}) {
    const entry = this.get(chatId);
    if (scope === 'daily') this.#rollDaily(entry, at ?? this.now());
    const counts = scope === 'daily' ? entry.dailyCounts : entry.chatCounts;
    const excluded = new Set([...excludeIds].map(String));
    return Object.entries(counts)
      .filter(([uid, count]) => !excluded.has(uid) && Number(count) > 0)
      .map(([uid, count]) => ({
        userId: uid,
        nick: entry.nicknames[uid] || uid,
        count: Number(count),
      }))
      .sort((a, b) => b.count - a.count || a.userId.localeCompare(b.userId))
      .slice(0, limit)
      .map((row, index) => ({ rank: index + 1, ...row }));
  }

  allChatIds() {
    return Object.keys(this.data.chats);
  }
}

export { DEFAULT_CHAT };
