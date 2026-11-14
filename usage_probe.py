"""Headless quota proof. Uses official clients, never reads authentication files."""

import argparse
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid

ROOT = Path(__file__).resolve().parent
DATA = ROOT / '.local'
ANTIGRAVITY_BUCKETS = {
    'gemini_weekly': 'gemini-weekly',
    'gemini_five_hour': 'gemini-5h',
    'argon_weekly': 'gemini-argon-wtu-weekly',
}


def number(value, low=0, high=None):
    if isinstance(value, bool) or not isinstance(value, (float, int)):
        return None
    if not math.isfinite(value) or value < low or (high is not None and value > high):
        return None
    return value


def timestamp(value):
    try:
        if isinstance(value, str):
            dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
            return dt.timestamp() if dt.tzinfo is not None else None
        return number(value)
    except (ValueError, OverflowError, OSError):
        return None


def window(used=None, remaining=None, reset=None, disabled=False, amount=None):
    return {
        'usedPercent': number(used, high=100),
        'remainingPercent': number(remaining, high=100),
        'remainingAmount': number(amount),
        'resetsAt': timestamp(reset),
        'disabled': disabled is True,
    }


def normalize(provider, payload):
    """Whitelist quota fields; never persist whole client payloads."""
    result = {'provider': provider, 'observedAt': time.time(), 'windows': {}}
    if provider == 'claude':
        limits = payload.get('rate_limits') or {}
        for name in ('five_hour', 'seven_day'):
            value = limits.get(name)
            if isinstance(value, dict):
                used = number(value.get('used_percentage'), high=100)
                result['windows'][name] = window(
                    used=used, remaining=100-used if used is not None else None,
                    reset=value.get('resets_at'))
    elif provider == 'antigravity':
        # Bucket identifiers are preserved, never guessed from model names.
        for key, value in (payload.get('quota') or {}).items():
            if not isinstance(value, dict):
                continue
            fraction = number(value.get('remaining_fraction'), high=1)
            reset = timestamp(value.get('reset_time'))
            if reset is None:
                seconds = number(value.get('reset_in_seconds'))
                reset = result['observedAt'] + seconds if seconds is not None else None
            result['windows'][key] = window(
                remaining=100*fraction if fraction is not None else None,
                reset=reset, disabled=value.get('disabled'),
                amount=value.get('remaining_amount'))
    elif provider == 'codex':
        buckets = payload.get('rateLimitsByLimitId') or {}
        limits = buckets.get('codex')
        if not isinstance(limits, dict):
            candidate = payload.get('rateLimits') or {}
            limits = candidate if candidate.get('limitId') in (None, 'codex') else {}
        # Inspect duration, not primary/secondary position. Limits can change.
        for field in ('primary', 'secondary'):
            value = limits.get(field)
            if not isinstance(value, dict):
                continue
            duration = number(value.get('windowDurationMins'))
            name = {300: 'five_hour', 10080: 'seven_day'}.get(duration, field)
            used = number(value.get('usedPercent'), high=100)
            result['windows'][name] = window(
                used=used, remaining=100-used if used is not None else None,
                reset=value.get('resetsAt'))
            result['windows'][name]['durationMinutes'] = duration
        if limits.get('planType') in ('plus', 'pro', 'free', 'team', 'business', 'enterprise'):
            result['plan'] = limits['planType']
    else:
        raise ValueError('Unknown provider')
    return result


def save(provider, value):
    DATA.mkdir(exist_ok=True)
    target = DATA / f'{provider}.json'
    temp = DATA / f'{provider}.{uuid.uuid4().hex}.tmp'
    try:
        temp.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)


def codex_snapshot(executable='codex', timeout=30):
    binary = shutil.which(executable)
    if not binary:
        raise RuntimeError('Codex executable not found; sign into the official Codex CLI first.')
    proc = subprocess.Popen(
        [binary, 'app-server'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, text=True, encoding='utf-8',
        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    messages = queue.Queue()

    def read():
        for line in proc.stdout:
            try:
                messages.put(json.loads(line))
            except ValueError:
                pass
        messages.put(None)

    thread = threading.Thread(target=read, daemon=True)
    thread.start()

    def send(message):
        proc.stdin.write(json.dumps(message) + '\n')
        proc.stdin.flush()

    def request(i, method, params=None):
        send({'id': i, 'method': method, **({'params': params} if params is not None else {})})
        deadline = time.monotonic() + timeout
        while True:
            try:
                msg = messages.get(timeout=max(0, deadline-time.monotonic()))
            except queue.Empty:
                raise RuntimeError(f'Codex {method} timed out') from None
            if msg is None:
                raise RuntimeError('Codex app-server exited before responding')
            if msg.get('id') == i:
                if 'error' in msg:
                    # No raw error payloads: auth diagnostics can contain account details.
                    raise RuntimeError(f'Codex {method} rejected (code {msg["error"].get("code")}); check official CLI sign-in.')
                return msg['result']

    try:
        request(1, 'initialize', {'clientInfo': {
            'name': 'peter_meter', 'title': 'Peter Meter quota proof', 'version': '0.1.0'}})
        send({'method': 'initialized'})
        return normalize('codex', request(2, 'account/rateLimits/read'))
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
        thread.join(timeout=1)
        proc.stdin.close()
        proc.stdout.close()


def run_client(arguments, timeout=30):
    try:
        result = subprocess.run(
            arguments, stdin=subprocess.DEVNULL, capture_output=True,
            text=True, encoding='utf-8', timeout=timeout,
            cwd=ROOT, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    except subprocess.TimeoutExpired:
        raise RuntimeError('Official usage command timed out; no automatic retry.') from None
    if result.returncode:
        raise RuntimeError(f'Official usage command exited {result.returncode}; check client sign-in.')
    try:
        return json.loads(result.stdout)
    except ValueError:
        raise RuntimeError('Client did not return expected JSON; check version/sign-in.') from None


def parse_claude_usage(envelope):
    if (envelope.get('is_error') is not False or envelope.get('local_command') != 'usage'
            or envelope.get('num_turns') != 0 or envelope.get('total_cost_usd') != 0):
        raise RuntimeError('Claude did not report a zero-turn local usage command.')
    text = envelope.get('result', '')
    if not isinstance(text, str):
        raise RuntimeError('Unexpected Claude usage response.')
    if re.search(r'last[\s-]known|rate limited', text, re.I):
        raise RuntimeError('Claude reports cached/rate-limited usage; preserving previous observation.')
    value = normalize('claude', {})
    for key, prefix in [('five_hour', 'Current session'), ('seven_day', 'Current week (all models)')]:
        match = re.search(r'^' + re.escape(prefix) + r':\s*([\d.]+)% used\s*[·-]\s*resets (.+)$', text, re.M)
        if not match:
            raise RuntimeError('Claude usage format changed or a requested window is unavailable.')
        used = number(float(match[1]), high=100)
        if used is None:
            raise RuntimeError('Invalid Claude percentage.')
        value['windows'][key] = window(used=used, remaining=100-used)
        # CLI text has no year/seconds. Preserve its timezone-bearing label verbatim.
        # Precise Unix reset times are available through the optional status-line bridge.
        value['windows'][key]['resetsText'] = match[2].strip()
    value['source'] = 'official-cli-local-usage'
    value['proof'] = {'numTurns': 0, 'totalCostUsd': 0}
    return value


def claude_snapshot(executable='claude'):
    binary = shutil.which(executable)
    if not binary:
        raise RuntimeError('Claude executable not found; sign into the official client first.')
    DATA.mkdir(exist_ok=True)
    empty_mcp = DATA / 'empty-mcp.json'
    empty_mcp.write_text('{"mcpServers":{}}\n', encoding='utf-8')
    # Only Anthropic's built-in /usage runs. No model prompt, custom hooks, or tools.
    return parse_claude_usage(run_client([
        binary, '--safe-mode', '--strict-mcp-config', '--mcp-config', str(empty_mcp),
        '--tools', '', '-p', '/usage', '--output-format', 'json']))


def parse_antigravity_usage(envelope):
    command = envelope.get('command') or {}
    usage = envelope.get('usage') or {}
    if (envelope.get('status') != 'SUCCESS' or command.get('name') != 'usage'
            or envelope.get('num_turns') != 0 or usage.get('total_tokens') != 0):
        raise RuntimeError('Antigravity did not report a zero-token local usage command.')
    buckets = {}
    for group in (command.get('data') or {}).get('groups', []):
        for bucket in group.get('buckets', []):
            if bucket.get('id') in ANTIGRAVITY_BUCKETS.values():
                buckets[bucket['id']] = bucket
    result = normalize('antigravity', {'quota': buckets})
    for key in ANTIGRAVITY_BUCKETS.values():
        value = result['windows'].get(key)
        if value is None or value['remainingPercent'] is None or value['resetsAt'] is None:
            raise RuntimeError('Antigravity is missing a requested bucket; check plan/client version.')
    result['source'] = 'official-cli-local-usage'
    result['proof'] = {'numTurns': 0, 'totalTokens': 0}
    return result


def antigravity_snapshot(executable=None):
    binary = shutil.which(executable or 'agy')
    if not binary and executable is None and (ROOT / '.tools/agy.exe').exists():
        binary = str(ROOT / '.tools/agy.exe')
    if not binary:
        raise RuntimeError('Official Antigravity CLI (agy) not found; see README.md.')
    return parse_antigravity_usage(run_client([
        binary, '-p', '/usage', '--output-format', 'json', '--print-timeout', '20s']))


def describe(value, observed):
    if value['disabled']:
        return 'disabled'
    reset = value['resetsAt']
    if reset is not None and reset <= time.time():
        return 'expired observation; refresh needed (do not assume 100%)'
    remaining = value['remainingPercent']
    usage = f'{remaining:g}% remaining' if remaining is not None else 'percentage unavailable'
    when = datetime.fromtimestamp(reset, timezone.utc).astimezone().isoformat(timespec='seconds') if reset else value.get('resetsText', 'unknown')
    age = max(0, int(time.time()-observed))
    return f'{usage}; resets {when}; observed {age}s ago'


def report():
    required = {
        'claude': [('five_hour', 'Current session'), ('seven_day', 'This week')],
        'codex': [('five_hour', '5-hour limit'), ('seven_day', 'Weekly limit')],
        'antigravity': [('gemini_weekly', 'Gemini Models weekly'),
                        ('gemini_five_hour', 'Gemini Models five-hour'),
                        ('argon_weekly', 'Gemini 4 Argon weekly')],
    }
    for provider, metrics in required.items():
        path = DATA / f'{provider}.json'
        snapshot = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {'windows': {}}
        print(provider.upper())
        for key, label in metrics:
            bucket = ANTIGRAVITY_BUCKETS.get(key) if provider == 'antigravity' else key
            value = snapshot['windows'].get(bucket)
            text = describe(value, snapshot['observedAt']) if value else 'not yet proven live'
            print(f'  {label}: {text}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for provider in ('codex', 'claude', 'antigravity'):
        snap = commands.add_parser(provider, help='One read through the official local client; no model turn')
        snap.add_argument('--executable', default=None)
    commands.add_parser('all', help='Read each provider once, save quota-only snapshots, and report')
    capture = commands.add_parser('capture', help='Receive official status-line JSON on stdin')
    capture.add_argument('provider', choices=['claude', 'antigravity'])
    settings = commands.add_parser('settings', help='Generate session-only settings; does not change user settings')
    settings.add_argument('provider', choices=['claude', 'antigravity'])
    commands.add_parser('report', help='Show all seven requested metrics and unverified gaps')
    args = parser.parse_args()
    collectors = {'codex': codex_snapshot, 'claude': claude_snapshot, 'antigravity': antigravity_snapshot}
    if args.command in collectors:
        options = {'executable': args.executable} if args.executable else {}
        value = collectors[args.command](**options)
        save(args.command, value)
        print(json.dumps(value, indent=2))
    elif args.command == 'all':
        failed = False
        for provider, collect in collectors.items():
            try:
                save(provider, collect())
            except (RuntimeError, OSError, ValueError) as error:
                print(f'{provider}: {error}', file=sys.stderr)
                failed = True
        report()
        return int(failed)
    elif args.command == 'capture':
        # Never echo or save full session input: it can contain email, prompts and paths.
        try:
            raw = sys.stdin.read(1024*1024+1)
            if len(raw) > 1024*1024:
                raise ValueError('Payload too large')
            payload = json.loads(raw)
            value = normalize(args.provider, payload)
            value['source'] = 'official-client-statusline'
            save(args.provider, value)
            print(f'Peter Meter: {len(value["windows"])} quota windows received')
        except (ValueError, TypeError, AttributeError, OSError):
            print('Peter Meter: quota data unavailable')
            return 1
    elif args.command == 'settings':
        DATA.mkdir(exist_ok=True)
        # Quoted executable and script paths support Windows folders containing spaces.
        cmd = f'"{sys.executable}" "{Path(__file__).resolve()}" capture {args.provider}'
        path = DATA / f'{args.provider}-settings.json'
        path.write_text(json.dumps({'statusLine': {'type': 'command', 'command': cmd}}, indent=2)+'\n', encoding='utf-8')
        print(path)
    else:
        report()


if __name__ == '__main__':
    try:
        sys.exit(main() or 0)
    except (RuntimeError, OSError, ValueError) as error:
        print(f'Probe failed: {error}', file=sys.stderr)
        sys.exit(1)
