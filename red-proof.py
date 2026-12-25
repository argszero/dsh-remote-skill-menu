#!/usr/bin/env python3
"""Mutation arms: each arm breaks one behaviour in a scratch copy of src/index.ts
and checks that the named tests fail. The working src/ is restored afterwards."""
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, 'src', 'index.ts')
TMP_ROOT = os.path.join(ROOT, 'redarm')

ARMS = [
    ('A1-drop-host-option', "host: host.id,", "", 'a live session with a selected host'),
    ('A2-hostIsOnlyMachine-false', "hostIsOnlyMachine: canSwitch === false,", "hostIsOnlyMachine: false,", 'marks hostIsOnlyMachine'),
    ('A3-always-delegate', "if (host === undefined) return original.call(controller, request, signal)", "return original.call(controller, request, signal)", 'reads that host'),
    ('A4-emit-every-change', "if (!tracker.changed(sessionId, selected)) return", "", 'unchanged selections do not'),
    ('A5-first-host-not-a-change', "const previous = this.seen.get(sessionId) ?? ''", "const previous = this.seen.get(sessionId) ?? next", 'first seen already on a host counts as a switch'),
    ('A6-modelInvocable-true', "modelInvocable: skill.invocation?.modelInvocable === true,", "modelInvocable: true,", 'reads that host'),
    ('A7-disposer-no-identity', "if (controller.list !== wrapper) return", "if (false) return", 'a stale disposer does not remove'),
    ('A8-no-userInvocable-filter', ".filter(skill => skill?.invocation?.userInvocable === true)", ".filter(() => true)", 'reads that host'),
    ('A9-no-remote-error-marker', "error.isDSHRemoteError = true", "error.isDSHRemoteError = false", 'session/not-found RemoteError'),
    ('A10-disposer-deletes-outer', "if (hadOwn && previous !== undefined) {", "if (false) {", 'a stale disposer does not remove'),
    ('A11-no-lease-release', "const release = lease?.[Symbol.asyncDispose]", "const release = undefined", 'acquires and releases a preset scope lease'),
]

env = dict(os.environ)
env['PATH'] = '/Users/argszero/.asdf/installs/nodejs/26.5.0/bin:' + env.get('PATH', '')

with open(SRC, 'r', encoding='utf-8') as f:
    original = f.read()

failures = []
try:
    for arm, old, new, expected in ARMS:
        if old not in original:
            print(f'{arm}: PATTERN NOT FOUND: {old!r}')
            failures.append(arm)
            continue
        mutated = original.replace(old, new, 1)
        work = os.path.join(TMP_ROOT, arm)
        shutil.rmtree(work, ignore_errors=True)
        shutil.copytree(SRC.rsplit('/', 1)[0], os.path.join(work, 'src'))
        with open(os.path.join(work, 'src', 'index.ts'), 'w', encoding='utf-8') as f:
            f.write(mutated)
        shutil.copy(os.path.join(ROOT, 'tsconfig.json'), work)
        subprocess.run(['npx', 'tsc'], cwd=work, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.copytree(os.path.join(work, 'lib'), os.path.join(ROOT, 'lib'), dirs_exist_ok=True)
        run = subprocess.run(['node', '--test', 'test/*.spec.mjs'], cwd=ROOT, env=env, capture_output=True, text=True)
        out = run.stdout + run.stderr
        failed = sorted({line.split('✖ ', 1)[1].split(' (', 1)[0].strip() for line in out.splitlines()
                         if line.strip().startswith('✖ ') and '(' in line})
        hit = [name for name in failed if expected in name]
        status = 'CAUGHT' if hit and run.returncode != 0 else 'SURVIVED'
        print(f'{arm}: {status} ({len(failed)} failed) hit={hit[:2]}')
        if status != 'CAUGHT':
            failures.append(arm)
finally:
    with open(SRC, 'w', encoding='utf-8') as f:
        f.write(original)
    subprocess.run(['npx', 'tsc'], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    shutil.rmtree(TMP_ROOT, ignore_errors=True)

print('FAILED ARMS:', failures if failures else 'none')
sys.exit(1 if failures else 0)
