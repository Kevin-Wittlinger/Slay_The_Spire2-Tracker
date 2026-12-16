// Host-only password reset for a player who is locked out: npm run reset-password -- <username>
// Sets a random temporary password, signs out every device and clears the sign-in lockout.
// It uses the database in .env (TURSO_DATABASE_URL and TURSO_AUTH_TOKEN), else the local file.
const crypto = require("crypto");
require("../lib/env").loadEnv();
const { openDb } = require("../lib/db");
const { hashPassword } = require("../lib/handler");

async function resetPassword(db, username) {
  const found = await db.execute({
    sql: "SELECT profile_id, username FROM profiles WHERE username = ?",
    args: [username],
  });
  if (!found.rows.length) return null;
  const id = Number(found.rows[0].profile_id);
  const password = crypto.randomBytes(12).toString("base64url"); // 16 characters
  const { salt, hash } = await hashPassword(password);
  const userKey = `login:user:${String(found.rows[0].username).toLowerCase()}`;
  await db.batch(
    [
      {
        sql: "UPDATE profiles SET password_salt = ?, password_hash = ? WHERE profile_id = ?",
        args: [salt, hash, id],
      },
      { sql: "DELETE FROM profile_sessions WHERE profile_id = ?", args: [id] },
      // substr, not LIKE: "_" is allowed in usernames and is a LIKE wildcard.
      {
        sql: "DELETE FROM rate_limits WHERE key = ? OR substr(key, 1, ?) = ?",
        args: [userKey, userKey.length + 1, `${userKey}:`],
      },
    ],
    "write",
  );
  return { username: found.rows[0].username, password };
}

async function main() {
  const username = (process.argv[2] || "").trim();
  if (!username) throw new Error("Usage: npm run reset-password -- <username>");
  console.log(`Database: ${process.env.TURSO_DATABASE_URL || process.env.DB_PATH || "local file (data/spire-ledger.db)"}`);
  const db = await openDb();
  try {
    const result = await resetPassword(db, username);
    if (!result) throw new Error(`No profile named "${username}".`);
    console.log(`Temporary password for ${result.username}: ${result.password}`);
    console.log("Send it privately and ask them to change it under Account.");
  } finally {
    db.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { resetPassword };
