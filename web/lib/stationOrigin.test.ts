// The address the player tells a listener to type into the apps.
import assert from 'node:assert/strict';
import test from 'node:test';
import { originForStation, stationAddress } from './stationOrigin';

const PAGE = 'https://radio.example.com';
const at = (apiUrl: string) => ({ ...originForStation(PAGE), apiUrl });

test('a same-origin station is the page it is on', () => {
  assert.equal(stationAddress(at('/api'), PAGE), PAGE);
});

test('a showcased station is its own site, not the page showing it', () => {
  assert.equal(stationAddress(originForStation('https://other.example.net/'), PAGE), 'https://other.example.net');
  assert.equal(stationAddress(originForStation('https://example.net/radio'), PAGE), 'https://example.net/radio');
});

test('a controller on a bare host of its own falls back to the page', () => {
  assert.equal(stationAddress(at('http://localhost:7701'), 'http://localhost:7700'), 'http://localhost:7700');
});
