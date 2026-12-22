import { EventEmitter } from "node:events";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  createGracefulShutdown,
  parseShutdownTimeoutMs,
  startServer,
  type ServerLogger,
  type ShutdownResult,
  type SignalTarget,
} from "../src/server.js";

function createTestLogger() {
  return {
    info: vi.fn<(message: string) => void>(),
    error: vi.fn<(message: string) => void>(),
  };
}

function createSignalTarget(): EventEmitter & SignalTarget {
  return new EventEmitter();
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return (server.address() as AddressInfo).port;
}

function httpGet(
  port: number,
  path: string,
  agent?: http.Agent,
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "GET",
        agent,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ statusCode: res.statusCode ?? 0, body });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function createDeferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("parseShutdownTimeoutMs", () => {
  it("returns the default for undefined, empty, or whitespace values", () => {
    expect(parseShutdownTimeoutMs(undefined)).toBe(DEFAULT_SHUTDOWN_TIMEOUT_MS);
    expect(parseShutdownTimeoutMs("")).toBe(DEFAULT_SHUTDOWN_TIMEOUT_MS);
    expect(parseShutdownTimeoutMs("   ")).toBe(DEFAULT_SHUTDOWN_TIMEOUT_MS);
  });

  it("parses valid positive timeout values", () => {
    expect(parseShutdownTimeoutMs("250")).toBe(250);
    expect(parseShutdownTimeoutMs("1500")).toBe(1500);
  });

  it("falls back to the default for invalid, zero, negative, or non-finite values", () => {
    expect(parseShutdownTimeoutMs("0")).toBe(DEFAULT_SHUTDOWN_TIMEOUT_MS);
    expect(parseShutdownTimeoutMs("-100")).toBe(DEFAULT_SHUTDOWN_TIMEOUT_MS);
    expect(parseShutdownTimeoutMs("not-a-number")).toBe(
      DEFAULT_SHUTDOWN_TIMEOUT_MS,
    );
    expect(parseShutdownTimeoutMs("Infinity")).toBe(
      DEFAULT_SHUTDOWN_TIMEOUT_MS,
    );
    expect(parseShutdownTimeoutMs("abc", 500)).toBe(500);
  });
});

describe("createGracefulShutdown", () => {
  const serversToClose: Server[] = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const server = serversToClose.pop();
      if (server && server.listening) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      }
    }
  });

  it("stops accepting new connections and shuts down cleanly when idle", async () => {
    const server = http.createServer(app);
    serversToClose.push(server);
    const port = await listen(server);
    const logger = createTestLogger();
    const onComplete = vi.fn();

    const controller = createGracefulShutdown(server, {
      timeoutMs: 1_000,
      logger,
      onComplete,
    });

    const initialResponse = await httpGet(port, "/health");
    expect(initialResponse.statusCode).toBe(200);

    const result = await controller.shutdown("SIGTERM");

    expect(result).toEqual({ signal: "SIGTERM", timedOut: false });
    expect(controller.isShuttingDown()).toBe(true);
    expect(server.listening).toBe(false);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(result);
    await expect(httpGet(port, "/health")).rejects.toThrow();
  });

  it("waits for active requests to finish within the timeout, including keep-alive connections", async () => {
    const requestStarted = createDeferred();
    const allowFinish = createDeferred();
    const testApp = express();

    testApp.get("/slow", (_req, res) => {
      requestStarted.resolve();
      void allowFinish.promise.then(() => {
        res.status(200).json({ finished: true });
      });
    });

    const server = http.createServer(testApp);
    serversToClose.push(server);
    const port = await listen(server);
    const agent = new http.Agent({ keepAlive: true });
    const logger = createTestLogger();

    const controller = createGracefulShutdown(server, {
      timeoutMs: 2_000,
      logger,
    });

    const activeRequest = httpGet(port, "/slow", agent);
    await requestStarted.promise;

    const shutdownPromise = controller.shutdown("SIGTERM");

    await expect(httpGet(port, "/slow")).rejects.toThrow();

    allowFinish.resolve();
    const [response, result] = await Promise.all([
      activeRequest,
      shutdownPromise,
    ]);

    agent.destroy();

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ finished: true });
    expect(result).toEqual({ signal: "SIGTERM", timedOut: false });
    expect(server.listening).toBe(false);
  });

  it("force-closes connections when active requests exceed the shutdown timeout", async () => {
    const requestStarted = createDeferred();
    const testApp = express();

    testApp.get("/hung", () => {
      requestStarted.resolve();
    });

    const server = http.createServer(testApp);
    serversToClose.push(server);
    const port = await listen(server);
    const logger = createTestLogger();
    const onComplete = vi.fn();

    const controller = createGracefulShutdown(server, {
      timeoutMs: 60,
      logger,
      onComplete,
    });

    const hungRequest = httpGet(port, "/hung").catch((error: Error) => error);
    await requestStarted.promise;

    const result = await controller.shutdown("SIGTERM");
    const requestOutcome = await hungRequest;

    expect(result).toEqual({ signal: "SIGTERM", timedOut: true });
    expect(requestOutcome).toBeInstanceOf(Error);
    expect(server.listening).toBe(false);
    expect(logger.error).toHaveBeenCalledWith(
      "Shutdown timed out after 60ms. Forcing remaining connections closed.",
    );
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(result);
  });

  it("prevents repeated shutdown attempts and returns the same promise", async () => {
    const requestStarted = createDeferred();
    const allowFinish = createDeferred();
    const testApp = express();

    testApp.get("/slow", (_req, res) => {
      requestStarted.resolve();
      void allowFinish.promise.then(() => {
        res.status(200).send("ok");
      });
    });

    const server = http.createServer(testApp);
    serversToClose.push(server);
    const port = await listen(server);
    const closeSpy = vi.spyOn(server, "close");
    const logger = createTestLogger();
    const onComplete = vi.fn();

    const controller = createGracefulShutdown(server, {
      timeoutMs: 2_000,
      logger,
      onComplete,
    });

    const activeRequest = httpGet(port, "/slow");
    await requestStarted.promise;

    const first = controller.shutdown("SIGTERM");
    const second = controller.shutdown("SIGINT");
    const third = controller.shutdown("manual");

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    allowFinish.resolve();
    const [response, result] = await Promise.all([activeRequest, first]);
    const repeatedAfterComplete = await controller.shutdown("SIGINT");

    expect(response.statusCode).toBe(200);
    expect(result).toEqual({ signal: "SIGTERM", timedOut: false });
    expect(repeatedAfterComplete).toEqual(result);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("handles SIGINT and SIGTERM signals and removes listeners after shutdown", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const server = http.createServer(app);
      serversToClose.push(server);
      await listen(server);

      const signalTarget = createSignalTarget();
      const logger = createTestLogger();
      const completed = new Promise<ShutdownResult>((resolve) => {
        createGracefulShutdown(server, {
          timeoutMs: 1_000,
          logger,
          signalTarget,
          onComplete: resolve,
        });
      });

      expect(signalTarget.listenerCount("SIGINT")).toBe(1);
      expect(signalTarget.listenerCount("SIGTERM")).toBe(1);

      signalTarget.emit(signal);
      signalTarget.emit(signal === "SIGINT" ? "SIGTERM" : "SIGINT");

      const result = await completed;

      expect(result).toEqual({ signal, timedOut: false });
      expect(server.listening).toBe(false);
      expect(signalTarget.listenerCount("SIGINT")).toBe(0);
      expect(signalTarget.listenerCount("SIGTERM")).toBe(0);
    }
  });

  it("resolves cleanly when shutdown is called on a server that is not listening", async () => {
    const server = http.createServer(app);
    const logger = createTestLogger();
    const controller = createGracefulShutdown(server, {
      timeoutMs: 500,
      logger,
    });

    const result = await controller.shutdown("SIGTERM");

    expect(result).toEqual({ signal: "SIGTERM", timedOut: false });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("removes signal listeners when the server closes externally", async () => {
    const server = http.createServer(app);
    serversToClose.push(server);
    await listen(server);

    const signalTarget = createSignalTarget();
    createGracefulShutdown(server, {
      timeoutMs: 500,
      signalTarget,
      logger: createTestLogger(),
    });

    expect(signalTarget.listenerCount("SIGINT")).toBe(1);
    expect(signalTarget.listenerCount("SIGTERM")).toBe(1);

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    expect(signalTarget.listenerCount("SIGINT")).toBe(0);
    expect(signalTarget.listenerCount("SIGTERM")).toBe(0);
  });
});

describe("startServer", () => {
  it("starts listening and shuts down gracefully on SIGTERM", async () => {
    const signalTarget = createSignalTarget();
    const logger = createTestLogger();
    let listeningPort = 0;
    let completedResolve!: (result: ShutdownResult) => void;
    const completed = new Promise<ShutdownResult>((resolve) => {
      completedResolve = resolve;
    });

    let started!: ReturnType<typeof startServer>;
    const listening = new Promise<number>((resolve) => {
      started = startServer(app, {
        port: 0,
        timeoutMs: 1_000,
        signalTarget,
        logger,
        onListening: (port) => {
          listeningPort = port;
          resolve(port);
        },
        onComplete: (result) => {
          completedResolve(result);
        },
      });
    });

    const port = await listening;
    expect(port).toBeGreaterThan(0);

    const health = await httpGet(listeningPort, "/health");
    expect(health.statusCode).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ status: "ok" });

    signalTarget.emit("SIGTERM");
    const result = await completed;

    expect(result).toEqual({ signal: "SIGTERM", timedOut: false });
    expect(started.server.listening).toBe(false);
  });
});
