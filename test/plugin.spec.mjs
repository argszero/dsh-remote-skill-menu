import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, mountList } from '../lib/index.js'

const AGENT = { id: 's-1', session: { id: 's-1' } }

const SKILLS = [
  { name: 'remote-skill', description: 'remote', invocation: { userInvocable: true, modelInvocable: true }, path: '/srv/p/.agents/skills/remote/SKILL.md', source: 'project-agents', provider: 'filesystem' },
  { name: 'model-only', description: 'm', invocation: { userInvocable: false, modelInvocable: true } },
  { name: 'user-only', description: 'u', whenToUse: 'when', invocation: { userInvocable: true, modelInvocable: false } },
]

/** Observation double: `using` needs Symbol.dispose. */
function observation(values = {}, header = { cwd: '/local/project' }) {
  return {
    projections: values === null ? undefined : { values },
    header,
    [Symbol.dispose]() {},
  }
}

/** A services object that also answers `get` like a Cordis context. */
function makeServices(over = {}) {
  const base = {
    sessionQuery: { observeSession: async () => observation({ workingDirectory: '/local/project', workingDirectoryHost: null, agentPreset: 'std' }) },
    agents: { get: () => undefined },
    workingDirectory: {
      host: () => undefined,
      ensure: async () => '/ensured',
      defaultDirectory: '/default',
    },
    skills: { list: async () => SKILLS },
    agentPresets: {
      serviceFor: () => undefined,
      acquireScope: async () => undefined,
      presetForSession: () => 'std',
    },
    execHostPolicy: { canSwitchHosts: () => true },
  }
  const services = { ...base, ...over }
  return { services, ctx: { ...services, get: name => services[name] } }
}

/** A catalog whose `list` lives on the prototype, like the real service. */
class FakeCatalog {
  calls = []

  constructor(ctx, result = { skills: [{ name: 'local', description: 'l', modelInvocable: true }] }) {
    this.ctx = ctx
    this.result = result
  }

  async list(request, signal) {
    this.calls.push({ request, signal })
    return this.result
  }
}

function hostController(over) {
  const { services, ctx } = makeServices(over)
  const controller = new FakeCatalog(ctx)
  const dispose = mountList(controller)
  return { controller, services, ctx, dispose }
}

test('a live session with a selected host reads that host\'s catalog', async () => {
  const listCalls = []
  const { controller, services } = hostController({
    agents: { get: id => id === 's-1' ? AGENT : undefined },
    workingDirectory: {
      host: session => session === AGENT.session ? { id: 'linux', cwd: '/srv/project' } : undefined,
      ensure: async () => '/ensured',
      defaultDirectory: '/default',
    },
    skills: { list: async (options) => { listCalls.push(options); return SKILLS } },
  })
  const signal = new AbortController().signal
  const value = await controller.list({ sessionId: 's-1' }, signal)
  assert.equal(controller.calls.length, 0, 'the original method is not called for a host session')
  assert.equal(listCalls.length, 1)
  assert.equal(listCalls[0].cwd, '/srv/project')
  assert.equal(listCalls[0].host, 'linux')
  assert.equal(listCalls[0].hostIsOnlyMachine, false)
  assert.equal(listCalls[0].scope, AGENT, 'a live agent is its own view scope')
  assert.deepEqual(value, {
    skills: [
      { name: 'remote-skill', path: '/srv/p/.agents/skills/remote/SKILL.md', description: 'remote', modelInvocable: true },
      { name: 'user-only', description: 'u', whenToUse: 'when', modelInvocable: false },
    ],
  })
  assert.equal(services.agents.get('s-1'), AGENT)
})

test('a live session on the local machine keeps the original method', async () => {
  const listCalls = []
  const { controller } = hostController({
    agents: { get: () => AGENT },
    skills: { list: async (options) => { listCalls.push(options); return SKILLS } },
  })
  const signal = new AbortController().signal
  const value = await controller.list({ sessionId: 's-1' }, signal)
  assert.equal(controller.calls.length, 1)
  assert.deepEqual(controller.calls[0], { request: { sessionId: 's-1' }, signal })
  assert.equal(listCalls.length, 0)
  assert.deepEqual(value, { skills: [{ name: 'local', description: 'l', modelInvocable: true }] })
})

test('a cold session reads the host from the workingDirectoryHost projection', async () => {
  const listCalls = []
  const { controller } = hostController({
    sessionQuery: {
      observeSession: async () => observation({ workingDirectory: '/local', workingDirectoryHost: { id: 'linux', cwd: '/srv/cold' }, agentPreset: 'std' }),
    },
    skills: { list: async (options) => { listCalls.push(options); return SKILLS } },
    execHostPolicy: { canSwitchHosts: () => { throw new Error('no Session on the cold path') } },
  })
  const value = await controller.list({ sessionId: 's-1' })
  assert.equal(controller.calls.length, 0)
  assert.equal(listCalls.length, 1)
  assert.equal(listCalls[0].cwd, '/srv/cold')
  assert.equal(listCalls[0].host, 'linux')
  assert.equal(listCalls[0].hostIsOnlyMachine, false, 'cold path cannot read the Session, local roots stay listed')
  assert.equal(listCalls[0].scope, undefined)
  assert.equal(value.skills.length, 2)
})

test('a cold session with a recorded preset acquires and releases a preset scope lease', async () => {
  let disposed = 0
  const lease = { key: { preset: 'scoped' }, [Symbol.asyncDispose]: async () => { disposed += 1 } }
  const listCalls = []
  const { controller } = hostController({
    sessionQuery: {
      observeSession: async () => observation({ workingDirectory: '/local', workingDirectoryHost: { id: 'linux', cwd: '/srv' }, agentPreset: 'std' }),
    },
    agentPresets: {
      serviceFor: () => undefined,
      acquireScope: async (id) => { assert.equal(id, 'std'); return lease },
      presetForSession: () => 'std',
    },
    skills: { list: async (options) => { listCalls.push(options); return SKILLS } },
  })
  await controller.list({ sessionId: 's-1' })
  assert.equal(listCalls[0].scope, lease.key)
  assert.equal(disposed, 1)
})

test('a failing preset scope lease falls back to the global registry and still releases', async () => {
  let disposed = 0
  const lease = { key: { preset: 'scoped' }, [Symbol.asyncDispose]: async () => { disposed += 1 } }
  const { controller } = hostController({
    sessionQuery: {
      observeSession: async () => observation({ workingDirectory: '/local', workingDirectoryHost: { id: 'linux', cwd: '/srv' }, agentPreset: 'gone' }),
    },
    agentPresets: {
      serviceFor: () => undefined,
      acquireScope: async () => lease,
      presetForSession: () => 'gone',
    },
    skills: { list: async () => { throw new Error('boom') } },
  })
  await assert.rejects(() => controller.list({ sessionId: 's-1' }), /skill listing failed: Error: boom/)
  assert.equal(disposed, 1, 'the lease is released even when the listing threw')
})

test('a live session whose allowed hosts are one machine marks hostIsOnlyMachine', async () => {
  const listCalls = []
  const { controller } = hostController({
    agents: { get: () => AGENT },
    workingDirectory: {
      host: () => ({ id: 'linux', cwd: '/srv/p' }),
      ensure: async () => '/ensured',
      defaultDirectory: '/default',
    },
    execHostPolicy: { canSwitchHosts: () => false },
    skills: { list: async (options) => { listCalls.push(options); return SKILLS } },
  })
  await controller.list({ sessionId: 's-1' })
  assert.equal(listCalls[0].hostIsOnlyMachine, true)
})

test('a live session prefers its preset-scoped skill registry', async () => {
  const scopedCalls = []
  const scoped = { list: async (options) => { scopedCalls.push(options); return SKILLS } }
  const { controller } = hostController({
    agents: { get: () => AGENT },
    workingDirectory: { host: () => ({ id: 'linux', cwd: '/srv/p' }), ensure: async () => '/x', defaultDirectory: '/x' },
    agentPresets: { serviceFor: (agent, service) => { assert.equal(agent, AGENT); assert.equal(service, 'skills'); return scoped } },
    skills: { list: async () => { throw new Error('global registry must not be read') } },
  })
  const value = await controller.list({ sessionId: 's-1' })
  assert.equal(scopedCalls.length, 1)
  assert.equal(value.skills.length, 2)
})

test('a cold session on the local machine delegates to the original method', async () => {
  const listCalls = []
  const { controller } = hostController({
    skills: { list: async (options) => { listCalls.push(options); return SKILLS } },
  })
  await controller.list({ sessionId: 's-1' })
  assert.equal(controller.calls.length, 1)
  assert.equal(listCalls.length, 0)
})

test('a request without a session id delegates to the original method', async () => {
  const { controller } = hostController()
  await controller.list({})
  await controller.list(undefined)
  assert.equal(controller.calls.length, 2)
})

test('a failing probe observation delegates so the original reports the failure', async () => {
  const { controller } = hostController({
    sessionQuery: { observeSession: async () => { throw new Error('gone') } },
  })
  const value = await controller.list({ sessionId: 'missing' })
  assert.equal(controller.calls.length, 1)
  assert.equal(controller.calls[0].request.sessionId, 'missing')
  assert.deepEqual(value, { skills: [{ name: 'local', description: 'l', modelInvocable: true }] })
})

test('a second observation that finds no session throws a structural session/not-found RemoteError', async () => {
  let calls = 0
  const { controller } = hostController({
    sessionQuery: {
      observeSession: async () => {
        calls += 1
        if (calls === 1) return observation({ workingDirectory: '/local', workingDirectoryHost: { id: 'linux', cwd: '/srv' } })
        throw { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }
      },
    },
  })
  await assert.rejects(() => controller.list({ sessionId: 's-9' }), (error) => {
    assert.equal(error.isDSHRemoteError, true)
    assert.equal(error.code, 'session/not-found')
    assert.deepEqual(error.details, { sessionId: 's-9' })
    return true
  })
})

test('an inspection failure maps to gateway/internal', async () => {
  let calls = 0
  const { controller } = hostController({
    sessionQuery: {
      observeSession: async () => {
        calls += 1
        if (calls === 1) return observation({ workingDirectory: '/local', workingDirectoryHost: { id: 'linux', cwd: '/srv' } })
        throw new Error('corrupt')
      },
    },
  })
  await assert.rejects(() => controller.list({ sessionId: 's-1' }), (error) => {
    assert.equal(error.code, 'gateway/internal')
    assert.match(error.message, /session "s-1" could not be inspected: Error: corrupt/)
    return true
  })
})

test('an absent skill registry maps to gateway/internal', async () => {
  const { controller } = hostController({
    agents: { get: () => AGENT },
    workingDirectory: { host: () => ({ id: 'linux', cwd: '/srv' }), ensure: async () => '/x', defaultDirectory: '/x' },
    skills: undefined,
    agentPresets: undefined,
  })
  await assert.rejects(() => controller.list({ sessionId: 's-1' }), (error) => {
    assert.equal(error.code, 'gateway/internal')
    assert.match(error.message, /skill registry is absent/)
    assert.equal(error.isDSHRemoteError, true)
    return true
  })
})

test('a listing failure maps to gateway/internal naming the cause', async () => {
  const { controller } = hostController({
    agents: { get: () => AGENT },
    workingDirectory: { host: () => ({ id: 'linux', cwd: '/srv' }), ensure: async () => '/x', defaultDirectory: '/x' },
    skills: { list: async () => { throw new Error('ssh down') } },
  })
  await assert.rejects(() => controller.list({ sessionId: 's-1' }), (error) => {
    assert.equal(error.code, 'gateway/internal')
    assert.match(error.message, /skill listing failed: Error: ssh down/)
    return true
  })
})

test('the disposer removes the own property and restores the prototype method', async () => {
  const { controller, dispose } = hostController()
  assert.equal(Object.hasOwn(controller, 'list'), true)
  dispose()
  assert.equal(Object.hasOwn(controller, 'list'), false)
  await controller.list({ sessionId: 's-1' })
  assert.equal(controller.calls.length, 1)
})

test('a stale disposer does not remove a newer mount, and the outer disposer restores', async () => {
  const { services, ctx } = makeServices()
  const controller = new FakeCatalog(ctx)
  const first = mountList(controller)
  const second = mountList(controller)
  first()
  assert.equal(Object.hasOwn(controller, 'list'), true, 'the newer wrapper is still installed')
  await controller.list({ sessionId: 's-1' })
  assert.equal(controller.calls.length, 1)
  second()
  assert.equal(Object.hasOwn(controller, 'list'), true, 'disposing the inner mount restores the outer wrapper')
  await controller.list({ sessionId: 's-1' })
  assert.equal(controller.calls.length, 2, 'the restored outer wrapper delegates to the original method')
  first()
  assert.equal(Object.hasOwn(controller, 'list'), false, 'disposing the outer mount restores the prototype method')
  assert.ok(services.skills)
})

test('apply shadows the service instance through a traced view and registers its disposer', async () => {
  const listCalls = []
  const { services, ctx } = makeServices({
    agents: { get: () => AGENT },
    workingDirectory: { host: () => ({ id: 'linux', cwd: '/srv' }), ensure: async () => '/x', defaultDirectory: '/x' },
    skills: { list: async (options) => { listCalls.push(options); return SKILLS } },
  })
  const controller = new FakeCatalog(ctx)
  const view = { [Symbol.for('cordis.original')]: controller }
  const effects = []
  const listeners = new Map()
  const emitted = []
  const pluginCtx = {
    sessionSkillCatalog: view,
    get: name => (name === 'sessionSkillCatalog' ? view : undefined),
    logger: { info: () => {} },
    effect: (factory) => { const dispose = factory(); effects.push(dispose); return dispose },
    on: (event, listener) => { listeners.set(event, listener); return () => {} },
    emit: (event, ...args) => { emitted.push([event, ...args]) },
  }
  apply(pluginCtx, {})
  assert.equal(Object.hasOwn(controller, 'list'), true, 'the original instance is shadowed, not the view')
  await controller.list({ sessionId: 's-1' })
  assert.equal(listCalls.length, 1)
  assert.equal(listCalls[0].host, 'linux')
  assert.equal(effects.length, 1)
  effects[0]()
  assert.equal(Object.hasOwn(controller, 'list'), false)
})

test('apply with hostLookup false does not shadow the service', async () => {
  const controller = new FakeCatalog(makeServices().ctx)
  const pluginCtx = {
    sessionSkillCatalog: controller,
    get: () => controller,
    effect: () => () => {},
    on: () => () => {},
    emit: () => {},
  }
  apply(pluginCtx, { hostLookup: false })
  assert.equal(Object.hasOwn(controller, 'list'), false)
})

test('a host switch emits agent-preset/selected; unchanged selections do not', () => {
  const pluginCtx = {
    sessionSkillCatalog: undefined,
    get: name => name === 'agentPresets' ? { presetForSession: () => 'std' } : undefined,
    effect: () => () => {},
    on: (event, listener) => { pluginCtx.listener = listener; return () => {} },
    emit: (event, ...args) => { pluginCtx.emitted.push([event, ...args]) },
    emitted: [],
  }
  apply(pluginCtx, { hostLookup: false })
  const session = { id: 's-1' }
  const change = data => pluginCtx.listener(session, { type: 'workspace-root/change', data })

  change({ cwd: '/local' })
  assert.equal(pluginCtx.emitted.length, 0, 'a local directory change is not a host switch')
  change({ cwd: '/local', host: { id: 'linux', cwd: '/srv' } })
  assert.deepEqual(pluginCtx.emitted, [['agent-preset/selected', 's-1', 'std']])
  change({ cwd: '/local', host: { id: 'linux', cwd: '/srv' } })
  assert.equal(pluginCtx.emitted.length, 1, 'the same host and cwd is not a switch')
  change({ cwd: '/local', host: { id: 'linux', cwd: '/srv/other' } })
  assert.equal(pluginCtx.emitted.length, 2, 'a new directory on the host is a switch')
  change({ cwd: '/local' })
  assert.equal(pluginCtx.emitted.length, 3, 'returning to the local machine is a switch')
  change({ cwd: '/local' })
  assert.equal(pluginCtx.emitted.length, 3)
  pluginCtx.listener(session, { type: 'user/message', data: { cwd: '/local' } })
  assert.equal(pluginCtx.emitted.length, 3, 'other events are ignored')
})

test('a session first seen already on a host counts as a switch', () => {
  const pluginCtx = {
    get: name => name === 'agentPresets' ? { presetForSession: () => 'std' } : undefined,
    effect: () => () => {},
    on: (event, listener) => { pluginCtx.listener = listener; return () => {} },
    emit: (event, ...args) => { pluginCtx.emitted.push([event, ...args]) },
    emitted: [],
  }
  apply(pluginCtx, { hostLookup: false })
  pluginCtx.listener({ id: 's-3' }, { type: 'workspace-root/change', data: { cwd: '/local', host: { id: 'linux', cwd: '/srv' } } })
  assert.deepEqual(pluginCtx.emitted, [['agent-preset/selected', 's-3', 'std']])
})

test('a null recorded preset is emitted as an empty string', () => {
  const pluginCtx = {
    get: name => name === 'agentPresets' ? { presetForSession: () => null } : undefined,
    effect: () => () => {},
    on: (event, listener) => { pluginCtx.listener = listener; return () => {} },
    emit: (event, ...args) => { pluginCtx.emitted.push([event, ...args]) },
    emitted: [],
  }
  apply(pluginCtx, { hostLookup: false })
  pluginCtx.listener({ id: 's-2' }, { type: 'workspace-root/change', data: { cwd: '/x', host: { id: 'linux', cwd: '/srv' } } })
  assert.deepEqual(pluginCtx.emitted, [['agent-preset/selected', 's-2', '']])
})

test('apply with invalidateCache false registers no session/event listener', () => {
  let onCalls = 0
  const pluginCtx = {
    sessionSkillCatalog: undefined,
    get: () => undefined,
    effect: () => () => {},
    on: () => { onCalls += 1; return () => {} },
    emit: () => {},
  }
  apply(pluginCtx, { invalidateCache: false })
  assert.equal(onCalls, 0)
})

test('apply with both halves off installs nothing', () => {
  let effectCalls = 0
  let onCalls = 0
  const controller = new FakeCatalog(makeServices().ctx)
  const pluginCtx = {
    sessionSkillCatalog: controller,
    get: () => controller,
    effect: () => { effectCalls += 1; return () => {} },
    on: () => { onCalls += 1; return () => {} },
    emit: () => {},
  }
  apply(pluginCtx, { hostLookup: false, invalidateCache: false })
  assert.equal(effectCalls, 0)
  assert.equal(onCalls, 0)
  assert.equal(Object.hasOwn(controller, 'list'), false)
})
