import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanPublicChannelDescription,
  publicTelegramAvatarUrl,
  publicTelegramUsername,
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
