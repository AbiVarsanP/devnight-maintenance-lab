import http, { type Server } from "node:http";
import type { Express } from "express";

export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;
export const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM"] as const;

export type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

export interface ShutdownResult {
  signal: ShutdownSignal | "manual";
  timedOut: boolean;
  error?: Error;
}

export interface ServerLogger {
  info(message: string): void;
  error(message: string): void;
}

export interface SignalTarget {
  on(signal: ShutdownSignal, listener: () => void): unknown;
  off(signal: ShutdownSignal, listener: () => void): unknown;
}

export interface GracefulShutdownOptions {
  timeoutMs?: number;
  logger?: ServerLogger;
  signalTarget?: SignalTarget;
  onComplete?: (result: ShutdownResult) => void;
}

export interface ShutdownController {
  shutdown(signal?: ShutdownSignal | "manual"): Promise<ShutdownResult>;
  isShuttingDown(): boolean;
  dispose(): void;
}

export interface StartServerOptions extends GracefulShutdownOptions {
  port?: number;
  onListening?: (port: number) => void;
}

export interface StartedServer {
  server: Server;
  controller: ShutdownController;
}

const defaultLogger: ServerLogger = {
  info: (message) => console.log(message),
  error: (message) => console.error(message),
};

export function parseShutdownTimeoutMs(
  value: string | undefined,
  fallback = DEFAULT_SHUTDOWN_TIMEOUT_MS,
): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

function isServerNotRunningError(error: Error): boolean {
  return (error as NodeJS.ErrnoException).code === "ERR_SERVER_NOT_RUNNING";
}

export function createGracefulShutdown(
  server: Server,
  options: GracefulShutdownOptions = {},
): ShutdownController {
  const timeoutMs =
    options.timeoutMs !== undefined &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const logger = options.logger ?? defaultLogger;
  const signalTarget = options.signalTarget;
  const onComplete = options.onComplete;

  let shutdownPromise: Promise<ShutdownResult> | null = null;
  const closeIdleConnectionsAfterResponse = (
    _request: http.IncomingMessage,
    response: http.ServerResponse,
  ): void => {
    response.once("finish", () => {
      if (shutdownPromise) {
        setImmediate(() => {
          if (shutdownPromise) {
            server.closeIdleConnections();
          }
        });
      }
    });
  };
  const signalListeners = new Map<ShutdownSignal, () => void>();

  const removeSignalListeners = (): void => {
    if (!signalTarget) {
      return;
    }

    for (const [signal, listener] of signalListeners) {
      signalTarget.off(signal, listener);
    }
    signalListeners.clear();
  };

  const cleanup = (): void => {
    removeSignalListeners();
    server.off("close", cleanup);
    server.off("request", closeIdleConnectionsAfterResponse);
  };

  const shutdown = (
    signal: ShutdownSignal | "manual" = "manual",
  ): Promise<ShutdownResult> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = new Promise<ShutdownResult>((resolve) => {
      let settled = false;
      let timedOut = false;

      logger.info(`Received ${signal}. Shutting down gracefully...`);

      const finish = (error?: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        cleanup();

        const normalizedError =
          error && !isServerNotRunningError(error) ? error : undefined;

        const result: ShutdownResult = normalizedError
          ? { signal, timedOut, error: normalizedError }
          : { signal, timedOut };

        if (normalizedError) {
          logger.error(`Error during shutdown: ${normalizedError.message}`);
        } else if (!timedOut) {
          logger.info("Server shut down gracefully.");
        }

        onComplete?.(result);
        resolve(result);
      };

      const timer = setTimeout(() => {
        timedOut = true;
        logger.error(
          `Shutdown timed out after ${timeoutMs}ms. Forcing remaining connections closed.`,
        );
        server.closeAllConnections();
      }, timeoutMs);
      timer.unref();

      try {
        server.close((error) => {
          finish(error);
        });
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });

    return shutdownPromise;
  };

  server.once("close", cleanup);
  server.on("request", closeIdleConnectionsAfterResponse);

  if (signalTarget) {
    for (const signal of SHUTDOWN_SIGNALS) {
      const listener = (): void => {
        void shutdown(signal);
      };
      signalListeners.set(signal, listener);
      signalTarget.on(signal, listener);
    }
  }

  return {
    shutdown,
    isShuttingDown: () => shutdownPromise !== null,
    dispose: cleanup,
  };
}

export function startServer(
  expressApp: Express,
  options: StartServerOptions = {},
): StartedServer {
  const port = options.port ?? Number(process.env.PORT ?? 3000);
  const timeoutMs =
    options.timeoutMs ?? parseShutdownTimeoutMs(process.env.SHUTDOWN_TIMEOUT_MS);
  const logger = options.logger ?? defaultLogger;
  const signalTarget = options.signalTarget ?? process;
  const onComplete =
    options.onComplete ??
    ((result: ShutdownResult) => {
      if (result.timedOut || result.error) {
        process.exitCode = 1;
      }
    });

  const server = http.createServer(expressApp);
  const controller = createGracefulShutdown(server, {
    timeoutMs,
    logger,
    signalTarget,
    onComplete,
  });

  server.listen(port, () => {
    const address = server.address();
    const listeningPort =
      address && typeof address === "object" ? address.port : port;
    if (options.onListening) {
      options.onListening(listeningPort);
    } else {
      logger.info(`Maintenance API listening on port ${listeningPort}`);
    }
  });

  return { server, controller };
}
