const { timingSafeEqual } = require("node:crypto");
const argon2 = require("argon2");
const { loadConfig } = require("../config/env");
const { createPool } = require("../db/pool");

const DEVELOPER_EMAIL = "sinoworkguma@gmail.com";
const GRAPHIC_DESIGNER_EMAIL = "Khanyisofetman@gmail.com";
const LOCK_NAME = "fetman_account_bootstrap";

const ACCOUNTS = {
  DEVELOPER: DEVELOPER_EMAIL,
  GRAPHIC_DESIGNER: GRAPHIC_DESIGNER_EMAIL,
};

async function bootstrapAccount(pool, { email, password }) {
  if (!Object.values(ACCOUNTS).includes(email)) {
    throw new Error("This account is not permitted.");
  }

  if (typeof password !== "string" || password.length < 8) {
    throw new Error("Choose a password of at least 8 characters.");
  }

  const connection = await pool.getConnection();
  let locked = false;

  try {
    const [lock] = await connection.query(
      "SELECT GET_LOCK(?, 10) AS acquired",
      [LOCK_NAME],
    );

    if (Number(lock[0]?.acquired) !== 1) {
      throw new Error("Could not acquire the account setup lock.");
    }

    locked = true;

    const [existing] = await connection.execute(
      "SELECT id FROM developer_account WHERE email = ? LIMIT 1",
      [email],
    );

    if (existing.length) {
      throw new Error("This account already exists; nothing was changed.");
    }

    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    const [result] = await connection.execute(
      "INSERT INTO developer_account (email, password_hash) VALUES (?, ?)",
      [email, passwordHash],
    );

    return result.insertId;
  } finally {
    try {
      if (locked) {
        await connection.query("SELECT RELEASE_LOCK(?)", [LOCK_NAME]);
      }
    } finally {
      connection.release();
    }
  }
}

function readHidden(promptText) {
  const input = process.stdin;

  if (!input.isTTY || typeof input.setRawMode !== "function") {
    return Promise.reject(
      new Error("Run this setup command in an interactive terminal."),
    );
  }

  process.stdout.write(promptText);
  input.setRawMode(true);
  input.resume();

  return new Promise((resolve, reject) => {
    let value = "";

    const finish = (error) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write("\n");
      error ? reject(error) : resolve(value);
    };

    const onData = (chunk) => {
      for (const character of chunk.toString()) {
        if (character === "\u0003") {
          return finish(new Error("Password entry was cancelled."));
        }
        if (character === "\r" || character === "\n") {
          return finish();
        }
        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
        } else if (character >= " ") {
          value += character;
        }
      }
    };

    input.on("data", onData);
  });
}

async function main() {
  const accountType = process.argv[2] || "DEVELOPER";
  const email = ACCOUNTS[accountType];

  if (!email) {
    throw new Error("Choose DEVELOPER or GRAPHIC_DESIGNER.");
  }

  const config = loadConfig();
  const pool = createPool(config);

  try {
    const first = await readHidden(`Password for ${email}: `);
    const second = await readHidden("Confirm password: ");

    const a = Buffer.from(first);
    const b = Buffer.from(second);

    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new Error("The passwords do not match.");
    }

    await bootstrapAccount(pool, { email, password: first });
    console.log(`${accountType} account created successfully.`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Account setup failed.");
    process.exitCode = 1;
  });
}

module.exports = {
  DEVELOPER_EMAIL,
  GRAPHIC_DESIGNER_EMAIL,
  bootstrapAccount,
  readHidden,
};
