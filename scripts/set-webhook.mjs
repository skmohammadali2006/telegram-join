#!/usr/bin/env node
// Registers the Telegram bot webhook that keeps join counts fresh.
//
//   pnpm set-webhook                 # set the webhook
//   pnpm set-webhook --info          # show what Telegram currently has
//   pnpm set-webhook --delete        # remove the webhook
//
// Reads TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and (optionally) SUPABASE_URL
// (or VITE_SUPABASE_URL) from the environment, then `.env`, `.env.local`,
// `supabase/.env` and `supabase/.env.production`. Values already present in the
// environment win. The bot token is never printed.
//
// Note: keep SUPABASE_URL out of supabase/.env.production, because
// `supabase secrets set` rejects reserved SUPABASE_* names. Put it in `.env`
// (as VITE_SUPABASE_URL) or pass `--url` instead.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

const HELP = `Usage: pnpm set-webhook [options]

Options:
  --url <https://...>   Webhook URL (default: $SUPABASE_URL/functions/v1/telegram-webhook)
  --info                Show the webhook Telegram currently has registered
  --delete              Remove the webhook
  -h, --help            Show this help

Environment (process env or .env / .env.local / supabase/.env.production):
  TELEGRAM_BOT_TOKEN        From @BotFather
  TELEGRAM_WEBHOOK_SECRET   Random secret, 16-256 chars of [A-Za-z0-9_-]
  SUPABASE_URL              e.g. https://<project-ref>.supabase.co
  VITE_SUPABASE_URL         Used for the URL if SUPABASE_URL is not set
                            (or skip both and pass --url)
`;

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { url: "", info: false, remove: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--info") options.info = true;
    else if (arg === "--delete") options.remove = true;
    else if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "--url") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) fail("--url needs a value, e.g. --url https://<ref>.supabase.co/functions/v1/telegram-webhook");
      options.url = value;
      i += 1;
    } else if (arg.startsWith("--url=")) {
      options.url = arg.slice("--url=".length);
    } else {
      fail(`Unknown option: ${arg}\n\n${HELP}`);
    }
  }
  if (options.info && (options.remove || options.url)) fail("Use --info on its own.");
  if (options.remove && options.url) fail("Use --delete on its own.");
  return options;
}

/** Minimal .env parser: KEY=value, optional surrounding quotes, # comments. */
function parseEnvFile(path) {
  const result = {};
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return result;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    result[match[1]] = value;
  }
  return result;
}

function loadEnv() {
  const files = [".env", ".env.local", "supabase/.env", "supabase/.env.production"].map((file) =>
    resolve(root, file),
  );
  const merged = {};
  for (const file of files) {
    if (!existsSync(file)) continue;
    Object.assign(merged, parseEnvFile(file));
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string" && value !== "") merged[key] = value;
  }
  return merged;
}

function redact(text, token) {
  let output = String(text ?? "");
  if (token) output = output.split(token).join("[redacted]");
  return output.replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot[redacted]");
}

function describeTelegramError(payload, status) {
  if (payload && typeof payload === "object" && typeof payload.description === "string") {
    return payload.description;
  }
  return `Telegram responded with HTTP ${status}`;
}

async function callTelegram(token, method, body) {
  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "network error";
    fail(`Couldn't reach the Telegram Bot API: ${redact(reason, token)}`);
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // Handled by the generic error below.
  }
  if (!response.ok || !payload?.ok) {
    fail(`Telegram rejected ${method}: ${redact(describeTelegramError(payload, response.status), token)}`);
  }
  return payload.result ?? {};
}

async function main() {
  const options = parseArgs(args);
  if (options.help) {
    console.log(HELP);
    return;
  }

  const env = loadEnv();
  const token = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  if (!token) {
    fail("TELEGRAM_BOT_TOKEN is not set. Create a bot with @BotFather and add its token to supabase/.env.production.");
  }
  if (/\s/.test(token)) fail("TELEGRAM_BOT_TOKEN contains whitespace. Copy the token again from @BotFather.");

  if (options.info) {
    const info = await callTelegram(token, "getWebhookInfo");
    console.log("Telegram webhook status\n");
    console.log(`  URL:              ${info.url || "(not set)"}`);
    console.log(`  Allowed updates:  ${(info.allowed_updates ?? []).join(", ") || "(default: all)"}`);
    console.log(`  Pending updates:  ${info.pending_update_count ?? 0}`);
    if (info.last_error_message) {
      const when = info.last_error_date
        ? new Date(info.last_error_date * 1000).toISOString()
        : "unknown time";
      console.log(`  Last error:       ${redact(info.last_error_message, token)} (${when})`);
    } else {
      console.log("  Last error:       none");
    }
    if (!info.url) {
      console.log("\nRun `pnpm set-webhook` to register the webhook.");
    }
    return;
  }

  if (options.remove) {
    await callTelegram(token, "deleteWebhook", { drop_pending_updates: false });
    console.log("✓ Telegram webhook removed. Manual “Sync now” in the admin dashboard still works.");
    return;
  }

  const secret = (env.TELEGRAM_WEBHOOK_SECRET ?? "").trim();
  if (!secret) {
    fail("TELEGRAM_WEBHOOK_SECRET is not set. Generate one with `openssl rand -hex 32` and add it to supabase/.env.production.");
  }
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(secret)) {
    fail("TELEGRAM_WEBHOOK_SECRET must be 16–256 characters using only A-Z, a-z, 0-9, _ and -. A 64-character hex string works well.");
  }

  let webhookUrl = options.url.trim();
  if (!webhookUrl) {
    const base = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
    if (!base) {
      fail("Pass --url https://<project-ref>.supabase.co/functions/v1/telegram-webhook, or set VITE_SUPABASE_URL in .env (or SUPABASE_URL in your environment).");
    }
    let parsed;
    try {
      parsed = new URL(base);
    } catch {
      fail(`SUPABASE_URL is not a valid URL: ${base}`);
    }
    if (parsed.protocol !== "https:") fail("SUPABASE_URL must start with https://");
    webhookUrl = `${base}/functions/v1/telegram-webhook`;
    if (base.includes("/functions/v1")) webhookUrl = `${base}/telegram-webhook`;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(webhookUrl);
  } catch {
    fail(`The webhook URL is not valid: ${webhookUrl}`);
  }
  if (parsedUrl.protocol !== "https:") fail("The webhook URL must use https:// — Telegram only delivers webhooks over HTTPS.");
  if (parsedUrl.username || parsedUrl.password) fail("Remove credentials from the webhook URL.");
  if (!/\/telegram-webhook\/?$/.test(parsedUrl.pathname)) {
    console.warn(`! Note: ${parsedUrl.origin}${parsedUrl.pathname} does not end in /telegram-webhook. Make sure it points at the deployed telegram-webhook function.`);
  }

  await callTelegram(token, "setWebhook", {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: ["chat_member", "my_chat_member"],
    drop_pending_updates: false,
  });

  console.log("✓ Telegram webhook registered\n");
  console.log(`  URL:              ${webhookUrl}`);
  console.log("  Allowed updates:  chat_member, my_chat_member");
  console.log("  Secret token:     set (stored only in Supabase secrets and Telegram)\n");
  console.log("Next steps:");
  console.log("  1. Make sure the bot is an admin of your channel or group.");
  console.log("  2. Add TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID and TELEGRAM_WEBHOOK_SECRET to Supabase secrets.");
  console.log("  3. Press “Sync now” in the admin dashboard to confirm the bot can read the member count.");
  console.log("  4. Run `pnpm set-webhook --info` any time to check for delivery errors.");
}

await main();
