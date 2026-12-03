const session = require("express-session");

const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

class MySQLSessionStore extends session.Store {
  constructor(pool) {
    super();
    this.pool = pool;
    this.cleanupTimer = setInterval(
      () => this.clearExpired((error) => {
        if (error) {
          console.error("Expired session cleanup failed.");
        }
      }),
      CLEANUP_INTERVAL_MS,
    );
    this.cleanupTimer.unref();
  }

  get(sessionId, callback) {
    this.pool
      .execute(
        "SELECT data FROM sessions WHERE session_id = ? AND expires > ? LIMIT 1",
        [sessionId, Math.floor(Date.now() / 1000)],
      )
      .then(([rows]) => {
        if (!rows[0]) {
          callback(null, null);
          return;
        }

        const value = JSON.parse(rows[0].data);
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          callback(new Error("Stored session data is invalid."));
          return;
        }
        callback(null, value);
      })
      .catch(callback);
  }

  set(sessionId, value, callback) {
    let serialized;
    let expires;
    try {
      serialized = JSON.stringify(value);
      expires = getExpiration(value);
    } catch (error) {
      complete(callback, error);
      return;
    }

    this.pool
      .execute(
        "INSERT INTO sessions (session_id, expires, data) VALUES (?, ?, ?) " +
          "ON DUPLICATE KEY UPDATE expires = VALUES(expires), data = VALUES(data)",
        [sessionId, expires, serialized],
      )
      .then(() => complete(callback))
      .catch((error) => complete(callback, error));
  }

  touch(sessionId, value, callback) {
    let expires;
    try {
      expires = getExpiration(value);
    } catch (error) {
      complete(callback, error);
      return;
    }

    this.pool
      .execute(
        "UPDATE sessions SET expires = ? WHERE session_id = ?",
        [expires, sessionId],
      )
      .then(() => complete(callback))
      .catch((error) => complete(callback, error));
  }

  destroy(sessionId, callback) {
    this.pool
      .execute("DELETE FROM sessions WHERE session_id = ?", [sessionId])
      .then(() => complete(callback))
      .catch((error) => complete(callback, error));
  }

  deleteUserSessions(userId, executor = this.pool, callback) {
    if (typeof executor === "function") {
      callback = executor;
      executor = this.pool;
    }

    if (!executor || typeof executor.execute !== "function") {
      const error = new Error("A valid database executor is required.");
      complete(callback, error);
      return Promise.reject(error);
    }

    const operation = executor.execute(
      `DELETE FROM sessions
       WHERE CASE
         WHEN JSON_VALID(data) = 1
         THEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId'))
         ELSE NULL
       END = CAST(? AS CHAR)`,
      [userId],
    ).then(() => undefined);

    if (typeof callback === "function") {
      operation.then(
        () => callback(null),
        (error) => callback(error),
      );
    }

    return operation;
  }

  clearExpired(callback) {
    this.pool
      .execute("DELETE FROM sessions WHERE expires <= ?", [
        Math.floor(Date.now() / 1000),
      ])
      .then(() => complete(callback))
      .catch((error) => complete(callback, error));
  }

  close() {
    clearInterval(this.cleanupTimer);
  }
}

function getExpiration(value) {
  const expiresAt = value.cookie?.expires
    ? new Date(value.cookie.expires).getTime()
    : Date.now() + SESSION_LIFETIME_MS;

  if (!Number.isFinite(expiresAt)) {
    throw new Error("Session expiration is invalid.");
  }

  return Math.floor(expiresAt / 1000);
}

function complete(callback, error) {
  if (typeof callback === "function") {
    callback(error);
  } else if (error) {
    process.nextTick(() => {
      throw error;
    });
  }
}

module.exports = { MySQLSessionStore };
