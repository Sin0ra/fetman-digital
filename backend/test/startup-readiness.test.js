const assert = require("node:assert/strict");
const session = require("express-session");
const { afterEach, describe, it } = require("node:test");
const { createApp } = require("../src/app");

const config = {
  environment: "test",
  sessionSecret: "test-only-session-secret-with-more-than-32-characters",
};

const servers = [];

async function createHarness(options = {}) {
  const pool = {
    async query() {
      return [[{ result: 1 }], []];
    },
  };

  const app = createApp(config, {
    pool,
    sessionStore: new session.MemoryStore(),
    startupReady: false,
    startupReadyTimeoutMs: options.timeoutMs ?? 1000,
  });

  const server = app.listen(0, "127.0.0.1");
  servers.push(server);

  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  return {
    app,
    url: `http://127.0.0.1:${server.address().port}`,
  };
}

async function request(url, pathname = "/api/not-found") {
  return fetch(`${url}${pathname}`);
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) =>
    new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  ));
});

describe("startup readiness gate", () => {
  it("allows requests after startup becomes ready", async () => {
    const { app, url } = await createHarness();

    const pendingRequest = request(url);
    await new Promise((resolve) => setTimeout(resolve, 20));

    app.locals.markStartupReady();

    const response = await pendingRequest;
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "Not found" });
  });

  it("returns a controlled 503 when startup fails", async () => {
    const { app, url } = await createHarness();

    const pendingRequest = request(url);
    await new Promise((resolve) => setTimeout(resolve, 20));

    app.locals.markStartupFailed();

    const response = await pendingRequest;
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: "Service unavailable",
    });
  });

  it("returns a controlled 503 when readiness exceeds its timeout", async () => {
    const { url } = await createHarness({ timeoutMs: 50 });

    const response = await request(url);

    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: "Service unavailable",
    });
  });

  it("releases concurrent requests when startup becomes ready", async () => {
    const { app, url } = await createHarness();

    const pendingRequests = Array.from(
      { length: 3 },
      () => request(url),
    );

    await new Promise((resolve) => setTimeout(resolve, 50));

    const responsesBeforeReady = await Promise.race([
      Promise.all(pendingRequests).then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 20)),
    ]);

    assert.equal(responsesBeforeReady, false);

    app.locals.markStartupReady();

    const responses = await Promise.all(pendingRequests);

    assert.deepEqual(
      responses.map((response) => response.status),
      [404, 404, 404],
    );
  });

  it("keeps the health endpoint accessible during startup", async () => {
    const { url } = await createHarness();

    const response = await request(url, "/api/health");

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ok",
      database: "connected",
    });
  });
});
