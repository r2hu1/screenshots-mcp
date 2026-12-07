export const LOG_LEVELS = ["debug", "info", "warn", "error", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const SEVERITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const REDACT_KEYS =
  /^(token|access[_-]?token|refresh[_-]?token|authorization|proxy[_-]?authorization|cookie|set-cookie|cookies|headers|secret|client[_-]?secret|apikey|api[_-]?key|password|credential|credentials)$/i;

export type LogFields = Record<string, unknown>;

export interface Logger {
  readonly level: LogLevel;
  child(bindings: LogFields): Logger;
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth]";
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT_KEYS.test(k) ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function createLogger(level: LogLevel = "info", base: LogFields = {}): Logger {
  const threshold = SEVERITY[level];
  const safeBase = redact(base) as LogFields;

  const write = (lvl: Exclude<LogLevel, "silent">, msg: string, fields?: LogFields): void => {
    if (SEVERITY[lvl] < threshold) return;
    const record: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level: lvl,
      msg,
      ...safeBase,
      ...(fields ? (redact(fields) as LogFields) : {}),
    };
    let line: string;
    try {
      line = JSON.stringify(record);
    } catch {
      line = JSON.stringify({ ts: record.ts, level: lvl, msg, logError: "unserializable fields" });
    }
    // stdout is reserved for the MCP protocol. All logs go to stderr.
    process.stderr.write(line + "\n");
  };

  return {
    level,
    child(bindings) {
      return createLogger(level, { ...safeBase, ...bindings });
    },
    debug: (m, f) => write("debug", m, f),
    info: (m, f) => write("info", m, f),
    warn: (m, f) => write("warn", m, f),
    error: (m, f) => write("error", m, f),
  };
}

export const nullLogger: Logger = createLogger("silent");
