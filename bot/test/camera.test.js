import assert from "node:assert/strict";
import { test } from "node:test";
import { Vec3 } from "vec3";
import { followCamera, roomBehind, turnBetween } from "../src/bot/camera.js";

// Yaw 0 looks north (-z): the camera stands to the south (+z).
const botAt = (solid = () => false) => ({
  entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
  blockAt: (p) => ({ boundingBox: solid(p.floored()) ? "block" : "empty" }),
});

test("turning takes the short way round", () => {
  assert.ok(Math.abs(turnBetween(3, -3) - (2 * Math.PI - 6)) < 1e-9);
  assert.ok(Math.abs(turnBetween(0, 1) - 1) < 1e-9);
});

test("the camera turns gently, and ends up behind the bot", () => {
  const bot = botAt();
  const next = followCamera(bot);
  assert.equal(next().yaw, 0);
  bot.entity.yaw = 3;
  assert.ok(next().yaw < 0.5);
  for (let i = 0; i < 60; i++) next();
  assert.ok(Math.abs(next().yaw - 3) < 0.01);
});

test("a wall behind the bot: the camera stays in front of it", () => {
  assert.equal(roomBehind(botAt(), 0, 0), 4);
  assert.ok(
    roomBehind(
      botAt((p) => p.z >= 2),
      0,
      0,
    ) < 1.5,
  );
});

test("a hedge behind the bot: the camera looks over it", () => {
  const view = followCamera(botAt((p) => p.z >= 2 && p.y <= 66))();
  assert.ok(view.up > 0.25);
  assert.ok(view.distance >= 2.2);
});

test("in a tunnel the camera takes the most open view", () => {
  const view = followCamera(botAt((p) => p.y >= 66 || p.z >= 2))();
  assert.ok(view.distance > 0.5);
});
