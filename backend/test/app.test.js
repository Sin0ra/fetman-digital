const assert = require("node:assert/strict");
const argon2 = require("argon2");
const session = require("express-session");
const { after, before, describe, it } = require("node:test");
const { createApp } = require("../src/app");
const { DEVELOPER_EMAIL, GRAPHIC_DESIGNER_EMAIL, bootstrapAccount } = require("../src/scripts/bootstrap-developer");

const password = "test-developer-password-123";
const designerPassword = "test-designer-password-123";
const config = {
  environment: "test",
  sessionSecret: "test-only-session-secret-with-more-than-32-characters",
  contactRecipient: "owner@example.test",
  smtp: { host: "" },
  mediaDirectory: "/tmp/fetman-test-media",
};
const state = { maintenance: "0", accounts: [], projects: [], media: [] };
let pool;
let sessionStore;
let server;
let baseUrl;

class TestSessionStore extends session.MemoryStore {
  constructor() {
    super();
    this.failNextRevocation = false;
    this.pendingRevocations = new Map();
  }

  async deleteUserSessions(userId, transaction) {
    if (this.failNextRevocation) {
      this.failNextRevocation = false;
      throw new Error("Simulated session revocation failure.");
    }

    if (!transaction) {
      throw new Error("A transaction connection is required.");
    }

    const sessionIds = Object.entries(this.sessions)
      .filter(([, serialized]) => {
        const storedSession = JSON.parse(serialized);
        return String(storedSession.userId) === String(userId);
      })
      .map(([sessionId]) => sessionId);

    this.pendingRevocations.set(transaction, sessionIds);
  }

  commitPending(transaction) {
    for (const sessionId of this.pendingRevocations.get(transaction) || []) {
      delete this.sessions[sessionId];
    }

    this.pendingRevocations.delete(transaction);
  }

  rollbackPending(transaction) {
    this.pendingRevocations.delete(transaction);
  }
}

function createPool() {
  return {
    async getConnection() {
      let snapshot;

      return {
        async beginTransaction() {
          snapshot = state.accounts.map((account) => ({
            id: account.id,
            password_hash: account.password_hash,
          }));
        },

        async execute(statement, values = []) {
          const sql = statement.replace(/\s+/g, " ").trim();

          if (sql.includes("SELECT id, password_hash") && sql.includes("FOR UPDATE")) {
            const account = state.accounts.find(
              (item) => String(item.id) === String(values[0]),
            );
            return [account ? [{
              id: account.id,
              password_hash: account.password_hash,
            }] : [], []];
          }

          if (sql.startsWith("UPDATE developer_account SET password_hash")) {
            const account = state.accounts.find(
              (item) => String(item.id) === String(values[1]),
            );
            if (!account) return [{ affectedRows: 0 }, []];
            account.password_hash = values[0];
            return [{ affectedRows: 1 }, []];
          }

          throw new Error(`Unexpected transaction SQL: ${sql}`);
        },

        async commit() {
          sessionStore.commitPending(this);
        },

        async rollback() {
          sessionStore.rollbackPending(this);

          if (snapshot) {
            for (const saved of snapshot) {
              const account = state.accounts.find(
                (item) => String(item.id) === String(saved.id),
              );
              if (account) account.password_hash = saved.password_hash;
            }
          }
        },

        release() {},
      };
    },
    async query() { return [[{ result: 1 }], []]; },
    async execute(statement, values = []) {
      const sql = statement.replace(/\s+/g, " ").trim();
      if (sql.includes("SELECT setting_value") && sql.includes("maintenance_mode")) return [[{ setting_value: state.maintenance, updated_at: "2026-11-03 10:00:00" }], []];
      if (sql.includes("SELECT id FROM developer_account WHERE email")) {
        const account = state.accounts.find((item) => item.email.toLowerCase() === String(values[0]).toLowerCase());
        return [account ? [{ id: account.id }] : [], []];
      }
      if (sql.includes("FROM developer_account WHERE email")) {
        const account = state.accounts.find((item) => item.email.toLowerCase() === String(values[0]).toLowerCase());
        return [account ? [{ ...account }] : [], []];
      }
      if (sql.includes("FROM developer_account WHERE id")) {
        const account = state.accounts.find((item) => String(item.id) === String(values[0]));
        if (!account) return [[], []];
        if (sql.includes("password_hash")) {
          return [[{ id: account.id, password_hash: account.password_hash }], []];
        }
        return [[{ id: account.id, email: account.email }], []];
      }
      if (sql.startsWith("SELECT COUNT(*) AS count FROM portfolio_projects WHERE published")) return [[{ count: state.projects.filter((item) => item.published).length }], []];
      if (sql.startsWith("SELECT COUNT(*) AS count FROM portfolio_projects")) return [[{ count: state.projects.length }], []];
      if (sql.startsWith("SELECT COUNT(*) AS count FROM media_assets")) return [[{ count: state.media.length }], []];
      if (sql.startsWith("UPDATE site_settings SET setting_value") && sql.includes("maintenance_mode")) { state.maintenance = values[0]; return [{ affectedRows: 1 }, []]; }
      if (sql.startsWith("SELECT id, title") && sql.includes("portfolio_projects")) return [state.projects.map((item) => ({ ...item })), []];
      if (sql.startsWith("SELECT title, department, description, image_asset_id AS imageAssetId")) {
        const project = state.projects.find((item) => String(item.id) === String(values[0]));
        return [project ? [{ title: project.title, department: project.department, description: project.description, imageAssetId: project.imageAssetId, imageUrl: project.imageUrl, projectUrl: project.projectUrl }] : [], []];
      }
      if (sql.startsWith("UPDATE portfolio_projects SET title = ?")) {
        const project = state.projects.find((item) => String(item.id) === String(values[8]));
        if (!project) return [{ affectedRows: 0 }, []];
        Object.assign(project, { title: values[0], description: values[1], category: values[2], imageAssetId: values[3], imageUrl: values[4], projectUrl: values[5], published: Boolean(values[6]), displayOrder: values[7] });
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith("INSERT INTO portfolio_projects")) {
        const project = { id: String(state.projects.length + 1), title: values[0], description: values[1], department: values[2], category: values[3], imageAssetId: values[4], imageUrl: values[5], projectUrl: values[6], published: Boolean(values[7]), displayOrder: values[8] };
        state.projects.push(project);
        return [{ insertId: project.id }, []];
      }
      if (sql.startsWith("SELECT storage_name") && sql.includes("media_assets")) return [[], []];
      throw new Error(`Unexpected SQL in active-scope test: ${sql}`);
    },
  };
}

function cookie(response) { return response.headers.get("set-cookie")?.split(";", 1)[0]; }
async function csrf(url, existingCookie) {
  const response = await fetch(`${url}/api/auth/csrf`, { headers: existingCookie ? { Cookie: existingCookie } : {} });
  return { response, cookie: cookie(response) || existingCookie, token: (await response.json()).csrfToken };
}
async function login(url, email = DEVELOPER_EMAIL, secret = password) {
  const token = await csrf(url);
  const response = await fetch(`${url}/api/auth/login`, { method: "POST", headers: { Cookie: token.cookie, "Content-Type": "application/json", "X-CSRF-Token": token.token }, body: JSON.stringify({ email, password: secret }) });
  return { response, cookie: cookie(response) || token.cookie };
}

before(async () => {
  state.accounts = [
    {
      id: 1,
      email: DEVELOPER_EMAIL,
      password_hash: await argon2.hash(password, { type: argon2.argon2id }),
    },
    {
      id: 2,
      email: GRAPHIC_DESIGNER_EMAIL,
      password_hash: await argon2.hash(designerPassword, { type: argon2.argon2id }),
    },
  ];
  pool = createPool();
  sessionStore = new TestSessionStore();
  server = createApp(config, { pool, sessionStore, loginLimit: 100 }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); });

describe("administrator authentication and shared portal", () => {
  it("returns health and safe API 404 responses", async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    const missing = await fetch(`${baseUrl}/api/not-found`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok", database: "connected" });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "Not found" });
  });

  it("rejects login without a CSRF token", async () => {
    const token = await csrf(baseUrl);
    const rejected = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { Cookie: token.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ email: DEVELOPER_EMAIL, password }),
    });
    assert.equal(token.response.status, 200);
    assert.equal(rejected.status, 403);
  });

  it("authenticates both administrators with independent credentials", async () => {
    for (const [id, email, secret] of [
      ["1", DEVELOPER_EMAIL, password],
      ["2", GRAPHIC_DESIGNER_EMAIL, designerPassword],
    ]) {
      const account = await login(baseUrl, email, secret);
      assert.equal(account.response.status, 200);
      assert.deepEqual(await account.response.json(), {
        user: { id, email },
      });

      const me = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: account.cookie },
      });
      assert.equal(me.status, 200);
      assert.deepEqual((await me.json()).user, { id, email });
    }
  });

  it("gives both administrators identical access to the maintenance controls", async () => {
    for (const [email, secret] of [
      [DEVELOPER_EMAIL, password],
      [GRAPHIC_DESIGNER_EMAIL, designerPassword],
    ]) {
      const account = await login(baseUrl, email, secret);
      const token = await csrf(baseUrl, account.cookie);
      const update = await fetch(`${baseUrl}/api/developer/maintenance`, {
        method: "PUT",
        headers: {
          Cookie: token.cookie,
          "X-CSRF-Token": token.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ enabled: true }),
      });

      assert.equal(update.status, 200, `${email} should have administrator access`);
      assert.deepEqual(await update.json(), { enabled: true });
    }
    assert.equal(state.maintenance, "1");
  });

  it("rejects unknown credentials with a generic response", async () => {
    const unknown = await login(baseUrl, "other@example.test");
    assert.equal(unknown.response.status, 401);
    assert.deepEqual(await unknown.response.json(), {
      error: "Invalid email or password.",
    });
  });

  it("protects portal routes and logs out correctly", async () => {
    const unauthenticated = await fetch(`${baseUrl}/api/developer/overview`);
    assert.equal(unauthenticated.status, 401);

    const account = await login(baseUrl);
    const token = await csrf(baseUrl, account.cookie);
    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: token.cookie, "X-CSRF-Token": token.token },
    });
    const me = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: account.cookie },
    });

    assert.equal(logout.status, 204);
    assert.equal(me.status, 401);
  });

  it("keeps public API content inaccessible while maintenance is enabled", async () => {
    state.maintenance = "1";
    const publicResponse = await fetch(`${baseUrl}/api/public/portfolio`);
    const health = await fetch(`${baseUrl}/api/health`);
    const me = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(publicResponse.status, 503);
    assert.equal(health.status, 200);
    assert.equal(me.status, 401);
    state.maintenance = "0";
  });
});

describe("developer portfolio updates", () => {
  function seedProject() {
    state.maintenance = "0";
    state.projects = [{ id: "7", department: "IT", title: "Existing project", description: "Stored description", category: "Business Website", imageAssetId: "12", imageUrl: "https://example.test/existing.webp", projectUrl: "https://example.test/existing", published: true, displayOrder: 3 }];
  }

  async function updateProject(body) {
    const owner = await login(baseUrl);
    const token = await csrf(baseUrl, owner.cookie);
    return fetch(`${baseUrl}/api/developer/portfolio/7`, { method: "PUT", headers: { Cookie: token.cookie, "X-CSRF-Token": token.token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }

  async function createProject(body) {
    const owner = await login(baseUrl);
    const token = await csrf(baseUrl, owner.cookie);
    return fetch(`${baseUrl}/api/developer/portfolio`, { method: "POST", headers: { Cookie: token.cookie, "X-CSRF-Token": token.token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }

  it("creates titled and untitled projects while retaining required category and department validation", async () => {
    state.projects = [];
    const required = { department: "Graphic Design", description: "Artwork", category: "Branding", projectUrl: "", published: true, displayOrder: 0 };
    for (const title of ["Named artwork", undefined, null, "", "   "]) {
      const response = await createProject({ ...required, ...(title === undefined ? {} : { title }) });
      assert.equal(response.status, 201);
      assert.equal(state.projects.at(-1).title, title?.trim() || null);
    }
    assert.equal((await createProject({ ...required, category: "" })).status, 400);
  });

  it("preserves omitted optional fields during an existing project update", async () => {
    seedProject();
    const response = await updateProject({ title: "Updated project", department: "IT", category: "Business Website", published: true, displayOrder: 3 });
    assert.equal(response.status, 200);
    assert.equal(state.projects[0].description, "Stored description");
    assert.equal(state.projects[0].imageAssetId, "12");
    assert.equal(state.projects[0].imageUrl, "https://example.test/existing.webp");
    assert.equal(state.projects[0].projectUrl, "https://example.test/existing");
  });

  it("preserves an existing title when an update omits title", async () => {
    seedProject();
    const response = await updateProject({ department: "IT", category: "Business Website", published: true, displayOrder: 3 });
    assert.equal(response.status, 200);
    assert.equal(state.projects[0].title, "Existing project");
  });

  it("normalizes blank text fields and explicitly clears image fields", async () => {
    seedProject();
    const response = await updateProject({ title: "Updated project", department: "IT", category: "Business Website", description: "   ", projectUrl: "   ", imageUrl: "   ", imageAssetId: "", published: true, displayOrder: 3 });
    assert.equal(response.status, 200);
    assert.equal(state.projects[0].description, "");
    assert.equal(state.projects[0].projectUrl, "");
    assert.equal(state.projects[0].imageUrl, null);
    assert.equal(state.projects[0].imageAssetId, null);
  });

  it("rejects department changes during an ordinary project update", async () => {
    seedProject();
    const response = await updateProject({ title: "Updated project", department: "Graphic Design", category: "Branding", published: true, displayOrder: 3 });
    assert.equal(response.status, 409);
    assert.equal(state.projects[0].department, "IT");
  });

  it("clears a Graphic Design project title when the update sends blank text", async () => {
    state.projects = [{ id: "7", department: "Graphic Design", title: "Existing artwork", description: "Stored description", category: "Branding", imageAssetId: "12", imageUrl: "https://example.test/existing.webp", projectUrl: "", published: true, displayOrder: 3 }];
    const response = await updateProject({ title: "   ", department: "Graphic Design", category: "Branding", published: true, displayOrder: 3 });
    assert.equal(response.status, 200);
    assert.equal(state.projects[0].title, null);
  });

  it("validates required fields during an existing project update", async () => {
    const isolatedServer = createApp(config, { pool, sessionStore: new session.MemoryStore(), loginLimit: 100 }).listen(0, "127.0.0.1");
    try {
      await new Promise((resolve, reject) => { isolatedServer.once("listening", resolve); isolatedServer.once("error", reject); });
      const isolatedBaseUrl = `http://127.0.0.1:${isolatedServer.address().port}`;
      const owner = await login(isolatedBaseUrl);
      assert.equal(owner.response.status, 200);
      const token = await csrf(isolatedBaseUrl, owner.cookie);
      assert.equal(token.response.status, 200);
      for (const field of ["department", "category"]) {
        seedProject();
        const body = { title: "Updated project", department: "IT", category: "Business Website", published: true, displayOrder: 3 };
        delete body[field];
        const response = await fetch(`${isolatedBaseUrl}/api/developer/portfolio/7`, { method: "PUT", headers: { Cookie: token.cookie, "X-CSRF-Token": token.token, "Content-Type": "application/json" }, body: JSON.stringify(body) });
        assert.equal(response.status, 400, `expected ${field} to be required`);
      }
    } finally {
      if (isolatedServer.listening) await new Promise((resolve, reject) => isolatedServer.close((error) => error ? reject(error) : resolve()));
    }
  });
});

describe("administrator account bootstrap", () => {
  it("creates both approved accounts with independent Argon2id hashes", async () => {
    for (const [email, secret, expectedId] of [
      [DEVELOPER_EMAIL, "a-secure-developer-password", 9],
      [GRAPHIC_DESIGNER_EMAIL, "a-secure-designer-password", 10],
    ]) {
      let inserted;
      let released = false;

      const connection = {
        async query() {
          return [[{ acquired: 1 }], []];
        },
        async execute(sql, values) {
          if (sql.startsWith("SELECT id")) return [[], []];
          inserted = values;
          return [{ insertId: expectedId }, []];
        },
        release() {
          released = true;
        },
      };

      const id = await bootstrapAccount({
        async getConnection() {
          return connection;
        },
      }, { email, password: secret });

      assert.equal(id, expectedId);
      assert.equal(inserted[0], email);
      assert.equal(inserted.length, 2);
      assert.notEqual(inserted[1], secret);
      assert.equal(await argon2.verify(inserted[1], secret), true);
      assert.equal(released, true);
    }
  });

  it("rejects unapproved emails and short passwords before database access", async () => {
    let connectionRequested = false;
    const pool = {
      async getConnection() {
        connectionRequested = true;
        throw new Error("Database should not be accessed.");
      },
    };

    await assert.rejects(
      () => bootstrapAccount(pool, {
        email: "wrong@example.com",
        password: "a-secure-password",
      }),
      /not permitted/,
    );

    await assert.rejects(
      () => bootstrapAccount(pool, {
        email: DEVELOPER_EMAIL,
        password: "short",
      }),
      /at least 8/,
    );

    assert.equal(connectionRequested, false);
  });

  it("does not overwrite an account that already exists", async () => {
    let inserted = false;
    const connection = {
      async query() {
        return [[{ acquired: 1 }], []];
      },
      async execute(sql) {
        if (sql.startsWith("SELECT id")) return [[{ id: 1 }], []];
        inserted = true;
        return [{ insertId: 2 }, []];
      },
      release() {},
    };

    await assert.rejects(
      () => bootstrapAccount({
        async getConnection() {
          return connection;
        },
      }, {
        email: DEVELOPER_EMAIL,
        password: "a-secure-developer-password",
      }),
      /already exists/,
    );

    assert.equal(inserted, false);
  });
});

describe("administrator password changes", () => {
  async function submitPasswordChange(account, body) {
    const token = await csrf(baseUrl, account.cookie);
    return fetch(`${baseUrl}/api/auth/change-password`, {
      method: "POST",
      headers: {
        Cookie: token.cookie,
        "X-CSRF-Token": token.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  it("changes the password and revokes only that administrator's sessions", async () => {
    const developer = state.accounts.find((item) => item.id === 1);
    const originalHash = developer.password_hash;
    const newPassword = "new-secure-developer-password";

    try {
      const currentSession = await login(baseUrl);
      const secondDeveloperSession = await login(baseUrl);
      const designerSession = await login(
        baseUrl,
        GRAPHIC_DESIGNER_EMAIL,
        designerPassword,
      );

      const response = await submitPasswordChange(currentSession, {
        currentPassword: password,
        newPassword,
        passwordConfirmation: newPassword,
      });

      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { message: "Password updated." });
      assert.equal(await argon2.verify(developer.password_hash, newPassword), true);

      const newCookie = cookie(response);
      assert.ok(newCookie, "A regenerated session cookie should be returned.");

      const currentUser = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: newCookie },
      });
      const oldUser = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: currentSession.cookie },
      });
      const secondUser = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: secondDeveloperSession.cookie },
      });
      const designerUser = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: designerSession.cookie },
      });

      assert.equal(currentUser.status, 200);
      assert.equal(oldUser.status, 401);
      assert.equal(secondUser.status, 401);
      assert.equal(designerUser.status, 200);
    } finally {
      developer.password_hash = originalHash;
    }
  });

  it("rejects an incorrect current password without changing the hash", async () => {
    const developer = state.accounts.find((item) => item.id === 1);
    const originalHash = developer.password_hash;
    const account = await login(baseUrl);

    const response = await submitPasswordChange(account, {
      currentPassword: "incorrect-current-password",
      newPassword: "another-secure-password",
      passwordConfirmation: "another-secure-password",
    });

    assert.equal(response.status, 400);
    assert.equal(developer.password_hash, originalHash);
  });

  it("rejects mismatched password confirmation", async () => {
    const developer = state.accounts.find((item) => item.id === 1);
    const originalHash = developer.password_hash;
    const account = await login(baseUrl);

    const response = await submitPasswordChange(account, {
      currentPassword: password,
      newPassword: "another-secure-password",
      passwordConfirmation: "different-secure-password",
    });

    assert.equal(response.status, 400);
    assert.equal(developer.password_hash, originalHash);
  });

  it("rolls back the password update when session revocation fails", async () => {
    const developer = state.accounts.find((item) => item.id === 1);
    const originalHash = developer.password_hash;
    const account = await login(baseUrl);

    sessionStore.failNextRevocation = true;

    const response = await submitPasswordChange(account, {
      currentPassword: password,
      newPassword: "rollback-test-password",
      passwordConfirmation: "rollback-test-password",
    });

    assert.equal(response.status, 500);
    assert.equal(developer.password_hash, originalHash);
    assert.equal(await argon2.verify(developer.password_hash, password), true);

    const stillAuthenticated = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: account.cookie },
    });
    assert.equal(stillAuthenticated.status, 200);
  });
});
