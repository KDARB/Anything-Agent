/**
 * Minimal structured logger.
 *
 * IMPORTANT: MCP servers speak JSON-RPC over stdout when using the stdio
 * transport. Any stray write to stdout corrupts the protocol stream, so this
 * logger writes exclusively to stderr. Keep it that way.
 */

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

function currentLevel(): LogLevel {
  const raw = (process.env.ANYTHING_AGENT_LOG_LEVEL ?? "info").toLowerCase();
  if (raw in LEVEL_ORDER) return raw as LogLevel;
  return "info";
}

function emit(level: Exclude<LogLevel, "silent">, msg: string, fields?: Record<string, unknown>) {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[currentLevel()]) return;
  const record = {
    t: new Date().toISOString(),
    level,
    msg,
    ...(fields ?? {}),
  };
  // Serialize defensively — never let a logging call throw.
  let line: string;
  try {
    line = JSON.stringify(record);
  } catch {
    line = JSON.stringify({ t: record.t, level, msg, note: "unserializable fields" });
  }
  process.stderr.write(line + "\n");
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

function make(bindings: Record<string, unknown>): Logger {
  return {
    debug: (m, f) => emit("debug", m, { ...bindings, ...f }),
    info: (m, f) => emit("info", m, { ...bindings, ...f }),
    warn: (m, f) => emit("warn", m, { ...bindings, ...f }),
    error: (m, f) => emit("error", m, { ...bindings, ...f }),
    child: (b) => make({ ...bindings, ...b }),
  };
}

export const logger = make({});
