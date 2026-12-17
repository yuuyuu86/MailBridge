// TriggerService: ARCHITECTURE.md §4/§11 — at most one runWorker trigger.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadGas } = require('./helpers/gas-mock.js');

test('isInstalled(): false when no trigger exists', () => {
  const { ctx } = loadGas();
  assert.equal(ctx.TriggerService.isInstalled(), false);
});

test('install(): creates exactly one trigger for the runWorker handler', () => {
  const { ctx, env } = loadGas();
  ctx.TriggerService.install(5);
  assert.equal(ctx.TriggerService.isInstalled(), true);
  assert.equal(env.triggers.length, 1);
  assert.equal(env.triggers[0].getHandlerFunction(), 'runWorker');
});

test('install(): calling it repeatedly (e.g. enableWorker() called multiple times) still leaves exactly one trigger', () => {
  const { ctx, env } = loadGas();
  ctx.TriggerService.install(5);
  ctx.TriggerService.install(5);
  ctx.TriggerService.install(10);
  assert.equal(env.triggers.length, 1);
});

test('install(): changing the interval re-installs (removes the old trigger, creates a new one)', () => {
  const { ctx, env } = loadGas();
  ctx.TriggerService.install(5);
  assert.equal(env.triggers[0].__kind, 'minutes');
  assert.equal(env.triggers[0].__n, 5);
  ctx.TriggerService.install(15);
  assert.equal(env.triggers.length, 1);
  assert.equal(env.triggers[0].__n, 15);
});

test('install(60): uses everyHours(1), not everyMinutes(60) — GAS only supports 1/5/10/15/30 for everyMinutes', () => {
  const { ctx, env } = loadGas();
  ctx.TriggerService.install(60);
  assert.equal(env.triggers[0].__kind, 'hours');
  assert.equal(env.triggers[0].__n, 1);
});

[1, 5, 10, 15, 30].forEach((minutes) => {
  test('install(' + minutes + '): uses everyMinutes(' + minutes + ')', () => {
    const { ctx, env } = loadGas();
    ctx.TriggerService.install(minutes);
    assert.equal(env.triggers[0].__kind, 'minutes');
    assert.equal(env.triggers[0].__n, minutes);
  });
});

test('uninstall(): removes the runWorker trigger and leaves unrelated triggers alone', () => {
  const { ctx, env } = loadGas();
  ctx.TriggerService.install(5);
  env.triggers.push({ getHandlerFunction: () => 'someOtherHandler' });
  ctx.TriggerService.uninstall();
  assert.equal(ctx.TriggerService.isInstalled(), false);
  assert.equal(env.triggers.length, 1);
  assert.equal(env.triggers[0].getHandlerFunction(), 'someOtherHandler');
});

test('enableWorker()/disableWorker() (Code.gs): round-trip through getWorkerStatus()', () => {
  const { ctx } = loadGas();
  let status = ctx.enableWorker();
  assert.equal(status.installed, true);
  status = ctx.enableWorker(); // called again, per the §4/§11 "at most one" contract
  assert.equal(status.installed, true);
  status = ctx.disableWorker();
  assert.equal(status.installed, false);
});

test('saveSettings(): re-installs the trigger at the new interval only when the worker is already running', () => {
  const { ctx, env } = loadGas();
  ctx.enableWorker();
  ctx.saveSettings({ pollIntervalMinutes: 30, processedLabel: 'MailBridge/Processed', defaultBodyMaxLength: 500, logRetention: 200, debugMode: false });
  assert.equal(env.triggers.length, 1);
  assert.equal(env.triggers[0].__n, 30);
});

test('saveSettings(): does NOT install a trigger when the worker was never enabled', () => {
  const { ctx, env } = loadGas();
  ctx.saveSettings({ pollIntervalMinutes: 30, processedLabel: 'MailBridge/Processed', defaultBodyMaxLength: 500, logRetention: 200, debugMode: false });
  assert.equal(env.triggers.length, 0);
});
