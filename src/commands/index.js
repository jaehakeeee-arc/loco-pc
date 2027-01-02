// Built-in command registry. Each module exports `commands` (or `command`):
// { name, aliases?, admin?, handler({ chat, args, rest, message, store, admin, session, selfId, receivedAt, log }) }
// handler may return { reply } to send a chat message.

function normalize(def, file) {
  if (!def || typeof def !== 'object') return null;
  if (typeof def.handler !== 'function' || !def.name) {
    throw new Error(file + ': command needs { name, handler }');
  }
  return {
    name: String(def.name),
    aliases: Array.isArray(def.aliases) ? def.aliases.map(String) : [],
    admin: Boolean(def.admin),
    handler: def.handler,
  };
}

const registry = new Map();

export function registerCommand(def) {
  const cmd = normalize(def, 'custom');
  if (!cmd) return null;
  for (const key of [cmd.name, ...cmd.aliases]) {
    const lower = key.toLowerCase();
    if (registry.has(lower) && registry.get(lower) !== cmd) {
      throw new Error('duplicate command name/alias: ' + key);
    }
    registry.set(lower, cmd);
  }
  return cmd;
}

export function findCommand(name) {
  return registry.get(String(name ?? '').toLowerCase()) ?? null;
}

export function listCommands() {
  return [...new Set(registry.values())];
}

export function registerMany(defs) {
  for (const def of defs) registerCommand(def);
}

export const COMMANDS = listCommands();
