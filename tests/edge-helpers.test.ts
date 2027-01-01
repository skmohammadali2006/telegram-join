import assert from "node:assert/strict";
import { test } from "node:test";
import {
  constantTimeEqualStrings,
  createAdminSession,
  sha256Hex,
  verifyAdminSession,
  verifyPassword,
} from "../supabase/functions/_shared/auth.ts";
import {
  buildCorsHeaders,
  clientCountry,
  clientIp,
  jsonResponse,
  preflightResponse,
  readJsonObject,
  type Env,
} from "../supabase/functions/_shared/http.ts";
import {
  describeDevice,
  fetchTelegramBotUsername,
  fetchTelegramChannelInfo,
  fetchTelegramMemberCount,
  isPlaceholderTelegramUrl,
  matchesTrackedChat,
  normalizeTelegramUrl,
  referrerHost,
  resolveEffectiveTelegramUrl,
  resolveTelegramChatId,
} from "../supabase/functions/_shared/telegram.ts";
import {
  formatDay,
  formatJoinRate,
  formatNumber,
  formatRelativeTime,
  joinRatePercent,
} from "../src/lib/format.ts";

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

// ---------------------------------------------------------------------------
// Telegram URL handling
// ---------------------------------------------------------------------------

test("normalizeTelegramUrl accepts and canonicalizes Telegram destinations", () => {
  assert.equal(normalizeTelegramUrl("https://t.me/your_channel"), "https://t.me/your_channel");
  assert.equal(normalizeTelegramUrl("t.me/My_Channel/"), "https://t.me/My_Channel");
  assert.equal(normalizeTelegramUrl("  http://telegram.me/My_Channel  "), "https://t.me/My_Channel");
  assert.equal(normalizeTelegramUrl("https://www.t.me/+AbC123"), "https://t.me/+AbC123");
  assert.equal(normalizeTelegramUrl("https://t.me/joinchat/AbC123"), "https://t.me/joinchat/AbC123");
  assert.equal(normalizeTelegramUrl("https://t.me/mybot?start=promo"), "https://t.me/mybot?start=promo");
  assert.equal(normalizeTelegramUrl("telegram.dog/name"), "https://t.me/name");
});

test("normalizeTelegramUrl rejects non-Telegram and malformed destinations", () => {
  const rejected = [
    "",
    "   ",
    "https://example.com/your_channel",
    "https://t.me.evil.example/name",
    "https://evil.example/t.me/name",
    "javascript:alert(1)",
    "tg://resolve?domain=name",
    "ftp://t.me/name",
    "https://user:pass@t.me/name",
    "https://t.me/",
    "https://t.me",
    "https://t.me////",
    "t.me/" + "a".repeat(600),
    null,
    undefined,
    42,
  ];
  for (const value of rejected) {
    assert.equal(normalizeTelegramUrl(value), null, `expected null for ${String(value)}`);
  }
});

test("placeholder detection only matches the seeded example", () => {
  assert.equal(isPlaceholderTelegramUrl("https://t.me/your_channel"), true);
  assert.equal(isPlaceholderTelegramUrl("https://t.me/your_channel/"), true);
  assert.equal(isPlaceholderTelegramUrl("https://t.me/real_channel"), false);
  assert.equal(isPlaceholderTelegramUrl(null), true);
});

test("resolveEffectiveTelegramUrl prefers dashboard, then environment, then placeholder", () => {
  assert.deepEqual(
    resolveEffectiveTelegramUrl("https://t.me/env_channel", "https://t.me/saved_channel"),
    { url: "https://t.me/saved_channel", source: "dashboard" },
  );
  // A placeholder saved in the database must not hide a real environment URL.
  assert.deepEqual(
    resolveEffectiveTelegramUrl("https://t.me/env_channel", "https://t.me/your_channel"),
    { url: "https://t.me/env_channel", source: "environment" },
  );
  assert.deepEqual(resolveEffectiveTelegramUrl("", "https://t.me/your_channel"), {
    url: "https://t.me/your_channel",
    source: "placeholder",
  });
  assert.deepEqual(resolveEffectiveTelegramUrl("not a url", null), {
    url: "https://t.me/your_channel",
    source: "placeholder",
  });
});

test("resolveTelegramChatId derives public usernames and requires an id for private invites", () => {
  assert.equal(resolveTelegramChatId("-1001234567890", "https://t.me/+hash"), "-1001234567890");
  assert.equal(resolveTelegramChatId("@explicit", "https://t.me/other"), "@explicit");
  assert.equal(resolveTelegramChatId("", "https://t.me/My_Channel"), "@My_Channel");
  assert.equal(resolveTelegramChatId(undefined, "t.me/My_Channel/42"), "@My_Channel");
  assert.equal(resolveTelegramChatId("", "https://t.me/+hash"), null);
  assert.equal(resolveTelegramChatId("", "https://t.me/joinchat/hash"), null);
  assert.equal(resolveTelegramChatId("", "https://t.me/c/12345/67"), null);
  assert.equal(resolveTelegramChatId("", "https://t.me/abc"), null); // too short for a username
  assert.equal(resolveTelegramChatId("", "not a link"), null);
});

test("matchesTrackedChat compares usernames case-insensitively and numeric ids exactly", () => {
  assert.equal(matchesTrackedChat("@MyChannel", { id: -100, username: "mychannel" }), true);
  assert.equal(matchesTrackedChat("@MyChannel", { id: -100, username: "other" }), false);
  assert.equal(matchesTrackedChat("@MyChannel", { id: -100 }), false);
  assert.equal(matchesTrackedChat("-100123", { id: -100123, username: "mychannel" }), true);
  assert.equal(matchesTrackedChat("-100123", { id: -100124 }), false);
  assert.equal(matchesTrackedChat("-100123", null), false);
});

test("fetchTelegramChannelInfo reads the public title, description and safe avatar", async () => {
  const page = `<!doctype html><html><head>
    <meta property="og:title" content="Fallback title">
    <meta property="og:description" content="You can view and join @mychannel right away.">
  </head><body>
    <div class="tgme_page_title"><span>My Channel</span></div>
    <div class="tgme_page_description" dir="auto">Daily updates &amp; guides<br>Join the chat.</div>
    <img class="tgme_page_photo_image" src="https://cdn1.telesco.pe/file/avatar.jpg">
  </body></html>`;
  const okFetch = (async () => new Response(page)) as unknown as typeof fetch;
  assert.deepEqual(await fetchTelegramChannelInfo("https://t.me/mychannel", okFetch), {
    title: "My Channel",
    description: "Daily updates & guides Join the chat.",
    photoUrl: "https://cdn1.telesco.pe/file/avatar.jpg",
  });

  const genericPage = `<!doctype html><html><head>
    <meta property="og:description" content="You can view and join @mychannel right away.">
  </head><body><div class="tgme_page_title"><span>My Channel</span></div></body></html>`;
  const genericFetch = (async () => new Response(genericPage)) as unknown as typeof fetch;
  assert.deepEqual(await fetchTelegramChannelInfo("https://t.me/mychannel", genericFetch), {
    title: "My Channel",
    description: null,
    photoUrl: null,
  });

  // Private invite links never fetch or scrape a public profile.
  assert.deepEqual(await fetchTelegramChannelInfo("https://t.me/+privateHash", okFetch), {
    title: null,
    description: null,
    photoUrl: null,
  });
});

test("fetchTelegramMemberCount reads the Bot API result and never leaks the token", async () => {
  const okFetch = (async () =>
    json({ ok: true, result: 1234 })) as unknown as typeof fetch;
  assert.deepEqual(await fetchTelegramMemberCount("SECRET_TOKEN", "@chat", okFetch), {
    ok: true,
    count: 1234,
  });

  const failFetch = (async () =>
    json({ ok: false, description: "Bad Request: chat not found" }, 400)) as unknown as typeof fetch;
  const failed = await fetchTelegramMemberCount("SECRET_TOKEN", "@chat", failFetch);
  assert.deepEqual(failed, { ok: false, description: "Bad Request: chat not found" });

  const throwFetch = (async () => {
    throw new Error("network down");
  }) as unknown as typeof fetch;
  assert.deepEqual(await fetchTelegramMemberCount("SECRET_TOKEN", "@chat", throwFetch), {
    ok: false,
    description: "telegram_request_failed",
  });

  const weirdFetch = (async () => json({ ok: true, result: "nope" })) as unknown as typeof fetch;
  assert.deepEqual(await fetchTelegramMemberCount("SECRET_TOKEN", "@chat", weirdFetch), {
    ok: false,
    description: "invalid_member_count",
  });
});

test("fetchTelegramBotUsername returns only a sanitized public bot username", async () => {
  const okFetch = (async () =>
    json({ ok: true, result: { id: 42, username: "telegram_join_bot" } })) as unknown as typeof fetch;
  assert.equal(await fetchTelegramBotUsername("SECRET_TOKEN", okFetch), "telegram_join_bot");

  const invalidFetch = (async () =>
    json({ ok: true, result: { id: 42, username: "not valid" } })) as unknown as typeof fetch;
  assert.equal(await fetchTelegramBotUsername("SECRET_TOKEN", invalidFetch), null);

  const failFetch = (async () =>
    json({ ok: false, description: "Unauthorized" }, 401)) as unknown as typeof fetch;
  assert.equal(await fetchTelegramBotUsername("SECRET_TOKEN", failFetch), null);
  assert.equal(await fetchTelegramBotUsername("", okFetch), null);
});

test("describeDevice produces compact device labels", () => {
  assert.equal(
    describeDevice(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
    ),
    "iPhone · Safari",
  );
  assert.equal(
    describeDevice(
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    ),
    "Android · Chrome",
  );
  assert.equal(
    describeDevice(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    ),
    "Windows · Edge",
  );
  assert.equal(
    describeDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0"),
    "macOS · Firefox",
  );
  assert.equal(describeDevice("TelegramBot (like TwitterBot)"), "Bot / preview");
  assert.equal(describeDevice(""), "Unknown");
  assert.equal(describeDevice(null), "Unknown");
});

test("referrerHost keeps only the hostname and strips www", () => {
  assert.equal(referrerHost("https://www.Example.com/path?q=1#secret"), "example.com");
  assert.equal(referrerHost("not a url"), null);
  assert.equal(referrerHost(""), null);
  assert.equal(referrerHost(null), null);
});

// ---------------------------------------------------------------------------
// Sessions and passwords
// ---------------------------------------------------------------------------

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("sha256Hex matches the known SHA-256 vector", async () => {
  assert.equal(
    await sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("verifyPassword compares without accepting empty or wrong values", async () => {
  assert.equal(await verifyPassword("correct horse battery staple", "correct horse battery staple"), true);
  assert.equal(await verifyPassword("wrong", "correct horse battery staple"), false);
  assert.equal(await verifyPassword("", ""), false);
  assert.equal(await verifyPassword("anything", ""), false);
  assert.equal(await constantTimeEqualStrings("abc", "abc"), true);
  assert.equal(await constantTimeEqualStrings("abc", "abd"), false);
  assert.equal(await constantTimeEqualStrings("abc", "abcd"), false);
});

test("admin session tokens round-trip, expire and reject tampering", async () => {
  const now = 1_800_000_000_000;
  const { token, expiresAt } = await createAdminSession(SECRET, 3600, now);
  assert.equal(expiresAt, Math.floor(now / 1000) + 3600);
  assert.equal(token.split(".").length, 2);

  const verified = await verifyAdminSession(token, SECRET, now + 1000);
  assert.equal(verified?.sub, "admin");
  assert.equal(verified?.exp, expiresAt);

  // Expired
  assert.equal(await verifyAdminSession(token, SECRET, now + 3601 * 1000), null);
  // Wrong secret
  assert.equal(await verifyAdminSession(token, "another-secret-that-is-long-enough-000", now + 1000), null);
  // Tampered payload
  const [payload, signature] = token.split(".");
  const flipped = (payload[0] === "e" ? "f" : "e") + payload.slice(1);
  assert.equal(await verifyAdminSession(`${flipped}.${signature}`, SECRET, now + 1000), null);
  // Tampered signature
  const badSignature = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
  assert.equal(await verifyAdminSession(`${payload}.${badSignature}`, SECRET, now + 1000), null);
  // Malformed inputs
  for (const bad of [null, "", "abc", "a.b.c", "!!!.@@@", token + ".extra"]) {
    assert.equal(await verifyAdminSession(bad, SECRET, now + 1000), null);
  }
  // Missing secret
  assert.equal(await verifyAdminSession(token, "", now + 1000), null);
});

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

test("CORS helper allows any origin by default and honors an allowlist", () => {
  const request = new Request("https://x.test", { headers: { Origin: "https://app.example" } });

  assert.equal(buildCorsHeaders(request, "*")["Access-Control-Allow-Origin"], "*");
  assert.equal(buildCorsHeaders(request, "")["Access-Control-Allow-Origin"], "*");
  assert.equal(
    buildCorsHeaders(request, "https://app.example, http://localhost:5173")[
      "Access-Control-Allow-Origin"
    ],
    "https://app.example",
  );
  // A non-matching origin does not get echoed back.
  const other = new Request("https://x.test", { headers: { Origin: "https://evil.example" } });
  assert.equal(
    buildCorsHeaders(other, "https://app.example")["Access-Control-Allow-Origin"],
    "https://app.example",
  );

  const preflight = preflightResponse(request, { ALLOWED_ORIGINS: "https://app.example" });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers") ?? "", /x-admin-token/);
});

test("jsonResponse includes CORS, no-store caching and the right status", async () => {
  const env: Env = { ALLOWED_ORIGINS: "https://app.example" };
  const request = new Request("https://x.test", {
    method: "POST",
    headers: { Origin: "https://app.example" },
  });
  const response = jsonResponse(request, env, { ok: true }, 201, { "Retry-After": "60" });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://app.example");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Retry-After"), "60");
  assert.deepEqual(await response.json(), { ok: true });
});

test("readJsonObject accepts small objects and rejects other shapes", async () => {
  const make = (body: string) =>
    new Request("https://x.test", { method: "POST", body, headers: { "Content-Type": "application/json" } });

  assert.deepEqual(await readJsonObject(make('{"action":"overview"}')), { action: "overview" });
  assert.deepEqual(await readJsonObject(make("")), {});
  assert.equal(await readJsonObject(make("[1,2,3]")), null);
  assert.equal(await readJsonObject(make('"text"')), null);
  assert.equal(await readJsonObject(make("not json")), null);
  assert.equal(await readJsonObject(make(JSON.stringify({ pad: "x".repeat(11_000) }))), null);
});

test("clientIp and clientCountry read common proxy headers", () => {
  const withCf = new Request("https://x.test", {
    headers: {
      "cf-connecting-ip": "203.0.113.9",
      "x-forwarded-for": "198.51.100.2, 10.0.0.1",
      "cf-ipcountry": "in",
    },
  });
  assert.equal(clientIp(withCf), "203.0.113.9");
  assert.equal(clientCountry(withCf), "IN");

  const withForwarded = new Request("https://x.test", {
    headers: { "x-forwarded-for": " 198.51.100.7 , 10.0.0.1", "x-country-code": "US" },
  });
  assert.equal(clientIp(withForwarded), "198.51.100.7");
  assert.equal(clientCountry(withForwarded), "US");

  const missing = new Request("https://x.test", { headers: { "cf-ipcountry": "XX" } });
  assert.equal(clientIp(missing), "unknown");
  assert.equal(clientCountry(missing), null);
});

// ---------------------------------------------------------------------------
// Frontend formatting helpers (pure, timezone-safe)
// ---------------------------------------------------------------------------

test("formatting helpers handle counts, rates and relative times", () => {
  const now = Date.UTC(2027, 0, 1, 12, 0, 0);
  assert.equal(formatNumber(1234567), "1,234,567");
  assert.equal(formatJoinRate(25, 100), "25%");
  assert.equal(formatJoinRate(1, 3), "33.3%");
  assert.equal(formatJoinRate(null, 100), "—");
  assert.equal(formatJoinRate(5, 0), "—");
  assert.equal(joinRatePercent(150, 100), 100);
  assert.equal(joinRatePercent(1, 4), 25);
  assert.equal(joinRatePercent(null, 10), 0);
  assert.equal(formatRelativeTime(new Date(now - 20_000).toISOString(), now), "just now");
  assert.equal(formatRelativeTime(new Date(now - 5 * 60_000).toISOString(), now), "5 minutes ago");
  assert.equal(formatRelativeTime(new Date(now - 3 * 3600_000).toISOString(), now), "3 hours ago");
  assert.equal(formatRelativeTime(null, now), "Never");
  assert.equal(formatRelativeTime("not-a-date", now), "Never");
  assert.equal(formatDay("2027-01-01"), "Jan 1");
  assert.equal(formatDay("2026-12-31"), "Dec 31");
});
