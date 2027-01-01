import assert from "node:assert/strict";
import { test } from "node:test";
import { landingHref, workspaceLandingHref } from "../src/lib/paths.ts";
import {
  cleanPublicChannelDescription,
  publicTelegramAvatarUrl,
  publicTelegramUsername,
  usableChannelPhotoUrl,
} from "../src/lib/telegram.ts";

test("publicTelegramUsername accepts only public channel profile links", () => {
  assert.equal(publicTelegramUsername("https://t.me/myspaceskmohamamdali"), "myspaceskmohamamdali");
  assert.equal(publicTelegramUsername("t.me/My_Channel/"), "My_Channel");
  assert.equal(publicTelegramUsername("https://t.me/+invitehash"), null);
  assert.equal(publicTelegramUsername("https://t.me/joinchat/abc"), null);
  assert.equal(publicTelegramUsername("https://t.me/channel/123"), null);
  assert.equal(publicTelegramUsername("https://t.me/share"), null);
});

test("publicTelegramAvatarUrl builds the deterministic Telegram userpic URL", () => {
  assert.equal(
    publicTelegramAvatarUrl("https://t.me/myspaceskmohamamdali"),
    "https://t.me/i/userpic/320/myspaceskmohamamdali.jpg",
  );
  assert.equal(publicTelegramAvatarUrl("https://t.me/+invitehash"), null);
});

test("cleanPublicChannelDescription keeps real descriptions and drops Telegram boilerplate", () => {
  assert.equal(cleanPublicChannelDescription("  Unlimited   free storage "), "Unlimited free storage");
  assert.equal(
    cleanPublicChannelDescription("You can view and join @trackingchannelxyz right away."),
    null,
  );
  assert.equal(cleanPublicChannelDescription(""), null);
});

test("usableChannelPhotoUrl accepts Telegram CDN, userpic and generated SVG avatars only", () => {
  assert.equal(
    usableChannelPhotoUrl("https://cdn5.telesco.pe/file/avatar.jpg"),
    "https://cdn5.telesco.pe/file/avatar.jpg",
  );
  assert.equal(
    usableChannelPhotoUrl("https://t.me/i/userpic/320/mychannel.jpg"),
    "https://t.me/i/userpic/320/mychannel.jpg",
  );
  const svg = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
  assert.equal(usableChannelPhotoUrl(svg), svg);
  assert.equal(usableChannelPhotoUrl("http://cdn5.telesco.pe/file/avatar.jpg"), null);
  assert.equal(usableChannelPhotoUrl("https://evil.example/avatar.jpg"), null);
  assert.equal(
    usableChannelPhotoUrl(`data:image/svg+xml;base64,${"A".repeat(120001)}`),
    null,
  );
  assert.equal(usableChannelPhotoUrl(42), null);
});

test("workspaceLandingHref gives the super admin the bare page and admins their slug page", () => {
  assert.equal(workspaceLandingHref("super_admin", "abc"), landingHref);
  assert.equal(workspaceLandingHref("admin", "Abc"), `${landingHref}?admin=abc`);
  assert.equal(workspaceLandingHref("admin", "my space"), `${landingHref}?admin=my%20space`);
  assert.equal(workspaceLandingHref("admin", null), landingHref);
  assert.equal(workspaceLandingHref("admin", "  "), landingHref);
});
