import assert from 'node:assert/strict';
import test from 'node:test';
import { pageTurn } from './page-turn';

const RAIL = [
  '/admin/dash',
  '/admin/library',
  '/admin/library/stems',
  '/admin/playlists',
  '/admin/connect',
  '/admin/connect?tab=mcp',
  '/admin/connect?tab=access',
  '/admin/settings',
];

test('a page further down the rail comes from below, one further up from above', () => {
  assert.deepEqual(pageTurn('/admin/dash', '/admin/settings', RAIL), ['admin-next']);
  assert.deepEqual(pageTurn('/admin/settings', '/admin/dash', RAIL), ['admin-prev']);
});

test('a nested page is its own item, not its parent', () => {
  assert.deepEqual(pageTurn('/admin/library', '/admin/library/stems', RAIL), ['admin-next']);
  assert.deepEqual(pageTurn('/admin/library/stems', '/admin/library', RAIL), ['admin-prev']);
  assert.deepEqual(pageTurn('/admin/library/stems', '/admin/playlists', RAIL), ['admin-next']);
});

test('a tab of the open page names no direction', () => {
  assert.equal(pageTurn('/admin/connect', '/admin/connect?tab=access', RAIL), undefined);
  assert.equal(pageTurn('/admin/connect', '/admin/connect', RAIL), undefined);
});

test('a page the rail does not list names no direction', () => {
  assert.equal(pageTurn('/admin/doctor', '/admin/dash', RAIL), undefined);
  assert.equal(pageTurn('/admin/dash', '/admin/doctor', RAIL), undefined);
  assert.equal(pageTurn('/admin/dash', '/admin/dashboard', RAIL), undefined);
  assert.equal(pageTurn(null, '/admin/dash', RAIL), undefined);
});
