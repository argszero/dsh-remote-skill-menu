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
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "remote-skill-menu";
/**
 * The plugin shadows the Remote catalog service: without it there is no
 * `skills/list` method to change.
 */
export declare const inject: string[];
/** What the loader entry may pass. */
export interface Config {
    /** Pass the session's selected execution host to the skill registry lookup; defaults to `true`. */
    hostLookup?: boolean;
    /** Re-announce a session's composition when its execution host changes so the client drops its cached catalog; defaults to `true`. */
    invalidateCache?: boolean;
}
/** Resolved configuration. */
export interface Settings {
    readonly hostLookup: boolean;
    readonly invalidateCache: boolean;
}
/** The selected execution host of one session: its handle and the directory relative paths resolve against. */
export interface HostRef {
    readonly id: string;
    readonly cwd: string;
}
/** One skill as the Remote returns it. */
export interface SkillEntry {
    readonly path?: string;
    readonly name: string;
    readonly description: string;
    readonly whenToUse?: string;
    readonly modelInvocable: boolean;
}
/**
 * Resolve configuration.
 * @param config - what the loader entry passed.
 * @returns the resolved settings; both halves on by default.
 * @throws when a named option is not a boolean.
 */
export declare function normalizeConfig(config?: Config): Settings;
/**
 * Read one host selection: a non-empty `id` and a string `cwd`.
 * @param raw - candidate value from a projection or an event payload.
 * @returns the host, or undefined for the local machine or any other shape.
 */
export declare function validHost(raw: unknown): HostRef | undefined;
/**
 * Read the host selection from the projection values of a Session observation.
 * `workingDirectoryHost` is the state of the working-directory host projection
 * (`packages/session/working-directory/src/index.ts:152`): `{ id, cwd }` on an
 * execution host, `null` on the local machine.
 * @param values - `observation.projections.values`.
 * @returns the selected host, or undefined.
 */
export declare function hostOfValues(values: unknown): HostRef | undefined;
/**
 * One comparable identity for a host selection; the local machine is `''`.
 * @param host - the selected host, or undefined for the local machine.
 * @returns the comparison key.
 */
export declare function hostKey(host: HostRef | undefined): string;
/**
 * Remembers which host selection was last seen for each session, so only a
 * real change of selection triggers a cache invalidation.
 */
export declare class HostSwitchTracker {
    private readonly seen;
    /**
     * Record the host now selected for one session and say whether it differs
     * from the last one seen. A session not seen before counts as local (`''`),
     * so the first observed selection on an execution host counts as a change.
     * @param sessionId - the session whose selection is reported.
     * @param host - the host now selected, or undefined for the local machine.
     * @returns whether the selection changed.
     */
    changed(sessionId: string, host: HostRef | undefined): boolean;
}
/**
 * Whether a thrown value is the Session-query "not found" error, whose code
 * survives as a property even across a module boundary.
 * @param error - the caught value.
 * @returns whether it carries `SESSION_QUERY_SESSION_NOT_FOUND`.
 */
export declare function isSessionNotFound(error: unknown): boolean;
/**
 * Build an error the Host gateway encodes as a Remote failure. The gateway's
 * `remoteErrorOf` check is structural (`isDSHRemoteError === true` and a string
 * `code`), so this needs no runtime dependency on the protocol package.
 * @param code - the Remote error code.
 * @param message - the diagnostic message.
 * @param details - the structured details of that code.
 * @returns the error to throw.
 */
export declare function remoteError(code: string, message: string, details: Record<string, unknown>): Error;
/** The slice of the catalog service this plugin wraps. */
export interface CatalogController {
    list(request: unknown, signal?: AbortSignal): Promise<unknown>;
    ctx?: unknown;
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
export declare function mountList(controller: CatalogController, log?: (message: string) => void): () => void;
/**
 * Install the host-aware catalog lookup and the host-switch cache invalidation
 * for as long as this plugin is mounted.
 * @param ctx - the plugin context.
 * @param config - what the loader entry passed.
 */
export declare function apply(ctx: unknown, config?: Config): void;
//# sourceMappingURL=index.d.ts.map