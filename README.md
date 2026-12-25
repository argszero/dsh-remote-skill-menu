# @argszero/dsh-remote-skill-menu

Show the selected execution host's project skills in the dsh Web `/` skill menu, and make the Web client drop its cached catalog when a session switches hosts.

Answers [discussion #16580](https://github.com/deepseek-ai/deepseek-harness/discussions/16580).

## The gap

The model-facing skill catalog already reads project skills on the execution host a Session selected: `tool-skill` passes `host` and `hostIsOnlyMachine` to the skill registry (`packages/skill/tool-skill/src/index.ts:103-115`).

The Web `/` menu reads the same registry through the Host Remote `sessionSkillCatalog.list`, which calls `skillRegistry.list({ cwd, scope })` with no host (`packages/api/session-controller/src/skill-catalog.ts:78`). On a Windows host with a remote Linux execution host, the menu therefore lists only the local machine's project skills.

The second half is the Web client's per-session catalog cache (`packages/client/ui-skill/src/client/index.ts:70`): it is keyed by session id alone and invalidated only on `agent-preset/selected`, `plugin-manager/changed` and connection reset. A host switch records a `workspace-root/change` session event and announces none of those, so a session warmed locally keeps showing the local catalog.

## What the plugin does

Mounted, it:

1. **Host-aware `skills/list`.** It shadows `list` as an own property of the `sessionSkillCatalog` service instance. The gateway resolves the method with `Reflect.get(callReceiver, implementation)`, so an own property wins whatever view resolved the service. For a Session with no execution host selected the call is delegated to the original method unchanged (the core path stays exactly what it was). For a Session whose selected execution host is set — a live Agent read through `workingDirectory.host(agent.session)`, or a cold Session read from the `workingDirectoryHost` projection — it repeats the lookup with `cwd: host.cwd`, `host: host.id` and `hostIsOnlyMachine`, and maps the result the same way the original does.
2. **Cache invalidation on a host switch.** It listens to `session/event`; when a `workspace-root/change` moves the Session's tool calls to a different host (or back to the local machine, or to a new directory on the host), it emits `agent-preset/selected` for that Session — a forwarded Host event the Web client's skill cache already invalidates on — so the next `/` menu opens a fresh catalog. The emitted preset is the Session's recorded preset (`agentPresets.presetForSession`) or `''`.

## Install

```sh
dsh plugin --profile <profile> add github:argszero/dsh-remote-skill-menu#v0.1.0
```

The plugin ships its own Cordis patch (`cordis.patch.yml`), which inserts the `remote-skill-menu` entry. Restart the host after installing; the patch is applied at the next launch.

## Configuration

```yaml
remote-skill-menu:
  hostLookup: true        # default true; false leaves the Remote list untouched
  invalidateCache: true   # default true; false registers no session/event listener
```

Setting both to `false` mounts nothing.

## Limits

- **Cold sessions and `hostIsOnlyMachine`.** `execHostPolicy.canSwitchHosts(session)` needs a live `Session` object. A live Agent is asked; a cold Session (no live Agent) is treated as `hostIsOnlyMachine: false`, so the local roots stay listed beside the host's. The live path matches the model-facing lookup.
- **Invalidation rides `agent-preset/selected`.** That event has one other Host listener, `cua`'s `tool-registration.ts:219`, which resyncs the Agent's CUA registration when it sees the event. The resync is harmless, and the Web client's `ui-commands` listener resets its directory state; `ui-skill` is the listener this plugin needs.
- **The cache invalidation is per session id.** A Session first seen already on a host counts as a switch once (one extra invalidation, harmless).
- **Verified on 0.3.0-rc.4 and 0.4.0-alpha.1.** `packages/api/session-controller/src/skill-catalog.ts` is unchanged since rc.4; the peer range admits both lines.

## Tests

```sh
npm test
```

Runs the compiled `lib/` against Node's test runner; `pretest` builds with `tsc`.
