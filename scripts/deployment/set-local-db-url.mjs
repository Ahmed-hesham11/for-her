// Writes DATABASE_URL into .env.local (git-ignored) using a HIDDEN password prompt. Never prints the password or the URL.
//
//   node scripts/deployment/set-local-db-url.mjs
//
// Host/database/user default to the existing Hostinger values; press Enter to accept them.
// Other lines in .env.local are preserved. Any previous DATABASE_URL line is replaced.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const envPath = path.resolve(process.cwd(), ".env.local");

function ask(question, { hidden = false, fallback = "" } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim() || fallback);
    });
  });
}

const host = await ask("DB host [srv991.hstgr.io]: ", { fallback: "srv991.hstgr.io" });
const port = await ask("DB port [3306]: ", { fallback: "3306" });
const db = await ask("DB name [u893466605_for_her]: ", { fallback: "u893466605_for_her" });
const user = await ask("DB user [u893466605_ahmed_hesham]: ", { fallback: "u893466605_ahmed_hesham" });
const password = await ask("DB password (hidden): ", { hidden: true });
if (!password) { console.error("No password entered; nothing written."); process.exit(1); }

const url = `mysql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(db)}`;
const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
const kept = existing.split(/\r?\n/).filter((l) => !/^\s*DATABASE_URL\s*=/.test(l));
while (kept.length && kept[kept.length - 1] === "") kept.pop();
kept.push(`DATABASE_URL=${url}`, "");
fs.writeFileSync(envPath, kept.join("\n"), { mode: 0o600 });
console.log(`Wrote DATABASE_URL to .env.local for host=${host} db=${db} user=${user} (password not shown).`);
