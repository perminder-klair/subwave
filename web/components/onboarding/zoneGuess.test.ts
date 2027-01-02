import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentZone, zoneCity } from './zoneGuess';

const guess = (zone: string) => zoneCity(currentZone(zone));

test('a zone the browser names the old way is looked up by its city\'s current name', () => {
  assert.equal(currentZone('Asia/Calcutta'), 'Asia/Kolkata');
  assert.equal(guess('Asia/Calcutta'), 'Kolkata');
  assert.equal(guess('Europe/Kiev'), 'Kyiv');
  assert.equal(guess('Asia/Saigon'), 'Ho Chi Minh');
  assert.equal(currentZone('America/Buenos_Aires'), 'America/Argentina/Buenos_Aires');
});

test('any other zone is left as it is, and one with no city in it gives none', () => {
  assert.equal(currentZone('Europe/London'), 'Europe/London');
  assert.equal(guess('America/New_York'), 'New York');
  assert.equal(guess('UTC'), '');
  assert.equal(guess('Etc/GMT+1'), '');
});
