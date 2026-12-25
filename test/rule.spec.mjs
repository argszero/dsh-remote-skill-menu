import assert from 'node:assert/strict'
import test from 'node:test'

import {
  HostSwitchTracker,
  hostKey,
  hostOfValues,
  isSessionNotFound,
  normalizeConfig,
  validHost,
} from '../lib/index.js'

test('validHost accepts id and cwd and rejects every other shape', () => {
  assert.deepEqual(validHost({ id: 'linux', cwd: '/srv/p' }), { id: 'linux', cwd: '/srv/p' })
  assert.equal(validHost(null), undefined)
  assert.equal(validHost(undefined), undefined)
  assert.equal(validHost('linux'), undefined)
  assert.equal(validHost({ id: '', cwd: '/srv/p' }), undefined)
  assert.equal(validHost({ id: 'linux' }), undefined)
  assert.equal(validHost({ id: 'linux', cwd: 3 }), undefined)
})

test('hostOfValues reads workingDirectoryHost from projection values', () => {
  assert.deepEqual(
    hostOfValues({ workingDirectoryHost: { id: 'linux', cwd: '/srv/p' } }),
    { id: 'linux', cwd: '/srv/p' },
  )
  assert.equal(hostOfValues({ workingDirectoryHost: null }), undefined)
  assert.equal(hostOfValues({}), undefined)
  assert.equal(hostOfValues(undefined), undefined)
})

test('hostKey compares host identity and cwd, local is the empty key', () => {
  assert.equal(hostKey(undefined), '')
  assert.equal(hostKey({ id: 'linux', cwd: '/a' }), hostKey({ id: 'linux', cwd: '/a' }))
  assert.notEqual(hostKey({ id: 'linux', cwd: '/a' }), hostKey({ id: 'linux', cwd: '/b' }))
  assert.notEqual(hostKey({ id: 'linux', cwd: '/a' }), hostKey({ id: 'wsl', cwd: '/a' }))
})

test('HostSwitchTracker reports only a changed selection', () => {
  const tracker = new HostSwitchTracker()
  assert.equal(tracker.changed('s-1', undefined), false, 'a locally started session is not a change')
  assert.equal(tracker.changed('s-1', undefined), false)
  assert.equal(tracker.changed('s-1', { id: 'linux', cwd: '/a' }), true, 'switching to a host is a change')
  assert.equal(tracker.changed('s-1', { id: 'linux', cwd: '/a' }), false, 'same host and cwd is not')
  assert.equal(tracker.changed('s-1', { id: 'linux', cwd: '/b' }), true, 'a new directory on the host is')
  assert.equal(tracker.changed('s-1', undefined), true, 'switching back to the local machine is')
  assert.equal(tracker.changed('s-2', { id: 'linux', cwd: '/a' }), true, 'sessions are tracked apart')
})

test('isSessionNotFound matches only the session-query code', () => {
  assert.equal(isSessionNotFound({ code: 'SESSION_QUERY_SESSION_NOT_FOUND' }), true)
  assert.equal(isSessionNotFound({ code: 'OTHER' }), false)
  assert.equal(isSessionNotFound(null), false)
  assert.equal(isSessionNotFound('SESSION_QUERY_SESSION_NOT_FOUND'), false)
})

test('normalizeConfig defaults both halves on and rejects non-boolean options', () => {
  assert.deepEqual(normalizeConfig(), { hostLookup: true, invalidateCache: true })
  assert.deepEqual(normalizeConfig({ hostLookup: false }), { hostLookup: false, invalidateCache: true })
  assert.deepEqual(normalizeConfig({ invalidateCache: false }), { hostLookup: true, invalidateCache: false })
  assert.throws(() => normalizeConfig({ hostLookup: 'yes' }), /hostLookup.*boolean/)
  assert.throws(() => normalizeConfig({ invalidateCache: 0 }), /invalidateCache.*boolean/)
})
