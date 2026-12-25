/**
 * Show the selected execution host's project skills in the web `/` skill menu,
 * and make the web client drop its cached catalog when a session switches hosts.
 *
 * The model-facing skill catalog already reads project skills on the execution
 * host a session selected: `tool-skill` passes `host` and `hostIsOnlyMachine`
 * to the skill registry (`packages/skill/tool-skill/src/index.ts:103-115`).
 * The web menu reads the same registry through the Host Remote
 * `sessionSkillCatalog.list`, whose body calls `skillRegistry.list({ cwd, scope })`
 * with no host (`packages/api/session-controller/src/skill-catalog.ts:78`), so
 * on a host with a remote execution host the menu lists only the local
 * machine's project skills.
 *
 * The second half is the web client's per-session catalog cache
 * (`packages/client/ui-skill/src/client/index.ts`): it is keyed by session id
 * and invalidated only on `agent-preset/selected`, `plugin-manager/changed`
 * and connection reset — a host switch records a `workspace-root/change`
 * session event and announces nothing the cache listens for.
 *
 * This plugin fixes both halves without touching core:
 *   - it shadows `list` as an own property of the `sessionSkillCatalog`
 *     service instance (the gateway resolves the method with
 *     `Reflect.get(callReceiver, implementation)`, so an own property wins
 *     whatever view resolved the service), delegating to the original method
 *     for every session with no execution host selected and re-running the
 *     lookup with `host` / `hostIsOnlyMachine` for a session that has one;
 *   - it watches `session/event` for `workspace-root/change` and, when the
 *     selected host changed, emits `agent-preset/selected` for that session —
 *     a forwarded Host event the client cache already listens to — so the
 *     next `/` menu opens a fresh catalog.
 *
 * @module @argszero/dsh-remote-skill-menu
 */

import type {} from '@deepseek-ai/cordis'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'remote-skill-menu'

/**
 * The plugin shadows the Remote catalog service: without it there is no
 * `skills/list` method to change.
 */
export const inject = ['sessionSkillCatalog']

/** What the loader entry may pass. */
export interface Config {
  /** Pass the session's selected execution host to the skill registry lookup; defaults to `true`. */
  hostLookup?: boolean
  /** Re-announce a session's composition when its execution host changes so the client drops its cached catalog; defaults to `true`. */
  invalidateCache?: boolean
}

/** Resolved configuration. */
export interface Settings {
  readonly hostLookup: boolean
  readonly invalidateCache: boolean
}

/** The selected execution host of one session: its handle and the directory relative paths resolve against. */
export interface HostRef {
  readonly id: string
  readonly cwd: string
}

/** One skill as the Remote returns it. */
export interface SkillEntry {
  readonly path?: string
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly modelInvocable: boolean
}

/**
 * Resolve configuration.
 * @param config - what the loader entry passed.
 * @returns the resolved settings; both halves on by default.
 * @throws when a named option is not a boolean.
 */
export function normalizeConfig(config: Config = {}): Settings {
  const hostLookup = config.hostLookup ?? true
  const invalidateCache = config.invalidateCache ?? true
  if (typeof hostLookup !== 'boolean') {
    throw new Error(`remote-skill-menu: \`hostLookup\` must be a boolean, got ${String(config.hostLookup)}`)
  }
  if (typeof invalidateCache !== 'boolean') {
    throw new Error(`remote-skill-menu: \`invalidateCache\` must be a boolean, got ${String(config.invalidateCache)}`)
  }
  return { hostLookup, invalidateCache }
}

/**
 * Read one host selection: a non-empty `id` and a string `cwd`.
 * @param raw - candidate value from a projection or an event payload.
 * @returns the host, or undefined for the local machine or any other shape.
 */
export function validHost(raw: unknown): HostRef | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { id, cwd } = raw as { id?: unknown; cwd?: unknown }
  if (typeof id !== 'string' || id.length === 0 || typeof cwd !== 'string') return undefined
  return { id, cwd }
}

/**
 * Read the host selection from the projection values of a Session observation.
 * `workingDirectoryHost` is the state of the working-directory host projection
 * (`packages/session/working-directory/src/index.ts:152`): `{ id, cwd }` on an
 * execution host, `null` on the local machine.
 * @param values - `observation.projections.values`.
 * @returns the selected host, or undefined.
 */
export function hostOfValues(values: unknown): HostRef | undefined {
  if (typeof values !== 'object' || values === null) return undefined
  return validHost((values as Record<string, unknown>)['workingDirectoryHost'])
}

/**
 * One comparable identity for a host selection; the local machine is `''`.
 * @param host - the selected host, or undefined for the local machine.
 * @returns the comparison key.
 */
export function hostKey(host: HostRef | undefined): string {
  return host === undefined ? '' : JSON.stringify([host.id, host.cwd])
}

/**
 * Remembers which host selection was last seen for each session, so only a
 * real change of selection triggers a cache invalidation.
 */
export class HostSwitchTracker {
  private readonly seen = new Map<string, string>()

  /**
   * Record the host now selected for one session and say whether it differs
   * from the last one seen. A session not seen before counts as local (`''`),
   * so the first observed selection on an execution host counts as a change.
   * @param sessionId - the session whose selection is reported.
   * @param host - the host now selected, or undefined for the local machine.
   * @returns whether the selection changed.
   */
  changed(sessionId: string, host: HostRef | undefined): boolean {
    const next = hostKey(host)
    const previous = this.seen.get(sessionId) ?? ''
    this.seen.set(sessionId, next)
    return next !== previous
  }
}

/**
 * Whether a thrown value is the Session-query "not found" error, whose code
 * survives as a property even across a module boundary.
 * @param error - the caught value.
 * @returns whether it carries `SESSION_QUERY_SESSION_NOT_FOUND`.
 */
export function isSessionNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && (error as { code?: unknown }).code === 'SESSION_QUERY_SESSION_NOT_FOUND'
}

/**
 * Build an error the Host gateway encodes as a Remote failure. The gateway's
 * `remoteErrorOf` check is structural (`isDSHRemoteError === true` and a string
 * `code`), so this needs no runtime dependency on the protocol package.
 * @param code - the Remote error code.
 * @param message - the diagnostic message.
 * @param details - the structured details of that code.
 * @returns the error to throw.
 */
export function remoteError(code: string, message: string, details: Record<string, unknown>): Error {
  const error = new Error(message) as Error & {
    code: string
    details: Record<string, unknown>
    isDSHRemoteError: true
  }
  error.name = 'RemoteError'
  error.code = code
  error.details = details
  error.isDSHRemoteError = true
  return error
}

/** The skill-record shape the registry returns (the fields this plugin reads). */
interface SkillLike {
  readonly name: string
  readonly path?: string
  readonly description: string
  readonly whenToUse?: string
  readonly invocation?: { readonly userInvocable?: boolean; readonly modelInvocable?: boolean }
}

/** Map one registry summary onto the Remote's entry shape, as the original method does. */
function toEntry(skill: SkillLike): SkillEntry {
  return {
    name: skill.name,
    ...(skill.path === undefined ? {} : { path: skill.path }),
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    modelInvocable: skill.invocation?.modelInvocable === true,
  }
}

/** Read one service off a Cordis context: `get` when present, a property otherwise. */
function serviceOf(services: unknown, key: string): any {
  if (typeof services !== 'object' || services === null) return undefined
  const source = services as Record<string, unknown> & { get?: (name: string) => unknown }
  if (typeof source.get === 'function') {
    const value = source.get(key)
    if (value !== undefined) return value
  }
  return source[key]
}

/** The slice of the catalog service this plugin wraps. */
export interface CatalogController {
  list(request: unknown, signal?: AbortSignal): Promise<unknown>
  ctx?: unknown
}

/**
 * Install the host-aware `list` on one sessionSkillCatalog instance.
 *
 * For a Session with no execution host selected, the call is delegated to the
 * original method unchanged — the core path stays exactly what it was. For a
 * Session whose selected execution host is set (live Agent or cold projection),
 * the lookup is repeated with `host` and `hostIsOnlyMachine`, mirroring the
 * model-facing lookup in `tool-skill`.
 *
 * @param controller - the sessionSkillCatalog instance.
 * @param log - optional diagnostic sink.
 * @returns the disposer that restores the previous method.
 */
export function mountList(controller: CatalogController, log?: (message: string) => void): () => void {
  const original = controller.list
  const hadOwn = Object.hasOwn(controller, 'list')
  const previous = hadOwn ? original : undefined
  const services = controller.ctx

  const wrapper = async function list(request: unknown, signal?: AbortSignal): Promise<unknown> {
    const sessionId = (request as { sessionId?: unknown } | undefined)?.sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      return original.call(controller, request, signal)
    }
    const sessionQuery = serviceOf(services, 'sessionQuery')
    const agents = serviceOf(services, 'agents')
    const workingDirectory = serviceOf(services, 'workingDirectory')

    // Probe first: a session on the local machine keeps the core path.
    let host: HostRef | undefined
    const liveProbe = agents?.get?.(sessionId)
    if (liveProbe !== undefined) {
      host = validHost(workingDirectory?.host?.(liveProbe.session))
    } else {
      try {
        using observation = await sessionQuery.observeSession(sessionId)
        host = hostOfValues(observation.projections?.values)
      } catch {
        // Let the original method report a missing or unreadable session.
        return original.call(controller, request, signal)
      }
    }
    if (host === undefined) return original.call(controller, request, signal)

    // A host is selected: repeat the original lookup with the host attached.
    let cwd: string | undefined
    let agentPreset: string | undefined
    try {
      using observation = await sessionQuery.observeSession(sessionId)
      if (observation.projections === undefined) {
        throw new Error('skill catalog requires a projected Session observation')
      }
      cwd = observation.projections.values.workingDirectory
        ?? observation.header.cwd
        ?? workingDirectory?.defaultDirectory
      agentPreset = observation.projections.values.agentPreset ?? undefined
      const live = agents?.get?.(sessionId)
      if (live !== undefined) {
        const selected = validHost(workingDirectory?.host?.(live.session))
        if (selected !== undefined) {
          host = selected
          cwd = selected.cwd
        } else {
          cwd = await workingDirectory.ensure(live, signal)
          host = undefined
        }
      } else {
        const selected = hostOfValues(observation.projections.values)
        if (selected !== undefined) {
          host = selected
          cwd = selected.cwd
        }
      }
    } catch (error: unknown) {
      if (isSessionNotFound(error)) {
        throw remoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
      }
      throw remoteError('gateway/internal', `session "${sessionId}" could not be inspected: ${String(error)}`, {})
    }
    if (host === undefined) return original.call(controller, request, signal)

    const live = agents?.get?.(sessionId)
    const presets = serviceOf(services, 'agentPresets')
    const scoped = live === undefined ? undefined : presets?.serviceFor?.(live, 'skills')
    const skillRegistry = scoped ?? serviceOf(services, 'skills')
    if (skillRegistry === undefined) {
      throw remoteError(
        'gateway/internal',
        'skill registry is absent: neither this session\'s agent preset nor the host composition mounts @deepseek-ai/dsh-skill',
        {},
      )
    }

    let lease: { readonly key?: unknown; [Symbol.asyncDispose]?: () => Promise<void> } | undefined
    if (live === undefined && presets !== undefined) {
      try {
        lease = await presets.acquireScope(agentPreset)
      } catch {
        // An unknown or unusable recorded preset falls back to the global registry.
        lease = undefined
      }
    }
    try {
      const scope = live ?? lease?.key
      // `canSwitchHosts` reads the Session, which a cold observation does not
      // hand us; on the cold path the local roots stay listed beside the host's.
      const canSwitch = live === undefined
        ? undefined
        : serviceOf(services, 'execHostPolicy')?.canSwitchHosts?.(live.session)
      const listed = await skillRegistry.list({
        cwd,
        host: host.id,
        hostIsOnlyMachine: canSwitch === false,
        scope,
      }) as readonly SkillLike[]
      const skills = (Array.isArray(listed) ? listed : []).filter(skill => skill?.invocation?.userInvocable === true)
      log?.(`remote-skill-menu: listed ${skills.length} skill(s) on execution host ${JSON.stringify(host.id)}`)
      return { skills: skills.map(toEntry) }
    } catch (error: unknown) {
      throw remoteError('gateway/internal', `skill listing failed: ${String(error)}`, {})
    } finally {
      const release = lease?.[Symbol.asyncDispose]
      if (release !== undefined) await release.call(lease)
    }
  }

  Object.defineProperty(controller, 'list', {
    value: wrapper,
    writable: true,
    configurable: true,
    enumerable: false,
  })

  return () => {
    // Identity is the test: a stale disposer must not remove a newer wrapper.
    if (controller.list !== wrapper) return
    if (hadOwn && previous !== undefined) {
      Object.defineProperty(controller, 'list', {
        value: previous,
        writable: true,
        configurable: true,
        enumerable: false,
      })
      return
    }
    delete (controller as Partial<CatalogController>).list
  }
}

/** The Cordis context slice this plugin uses. */
interface PluginContext {
  sessionSkillCatalog?: unknown
  get(name: string): unknown
  on(event: string, listener: (...args: any[]) => void): unknown
  emit(event: string, ...args: unknown[]): unknown
  effect(factory: () => () => void): unknown
  logger?: { info(message: string): void }
}

/**
 * Install the host-aware catalog lookup and the host-switch cache invalidation
 * for as long as this plugin is mounted.
 * @param ctx - the plugin context.
 * @param config - what the loader entry passed.
 */
export function apply(ctx: unknown, config: Config = {}): void {
  const settings = normalizeConfig(config)
  if (!settings.hostLookup && !settings.invalidateCache) return
  const host = ctx as PluginContext

  if (settings.hostLookup) {
    const view = host.sessionSkillCatalog ?? host.get('sessionSkillCatalog')
    if (view !== undefined) {
      // A traced view rebinds `ctx`; the method must be shadowed on the instance every view resolves to.
      const controller = ((view as Record<symbol, unknown>)[Symbol.for('cordis.original')] ?? view) as CatalogController
      const dispose = mountList(controller, message => host.logger?.info(message))
      host.effect(() => dispose)
    }
  }

  if (settings.invalidateCache) {
    const tracker = new HostSwitchTracker()
    host.on('session/event', (session: { id?: unknown; [field: string]: unknown } | undefined, event: { type?: unknown; data?: unknown } | undefined) => {
      if (event?.type !== 'workspace-root/change') return
      const data = (event.data ?? {}) as { host?: unknown }
      const selected = validHost(data.host)
      const sessionId = session?.id
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      if (!tracker.changed(sessionId, selected)) return
      let preset = ''
      try {
        const presets = serviceOf(ctx, 'agentPresets')
        preset = presets?.presetForSession?.(session) ?? ''
      } catch {
        preset = ''
      }
      // `agent-preset/selected` is a forwarded Host event the web client's skill
      // cache already invalidates on; the client ignores the argument values.
      host.emit('agent-preset/selected', sessionId, String(preset))
    })
  }
}
