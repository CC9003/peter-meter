import json
import unittest
from unittest.mock import patch

import usage_probe as probe


class QuotaTests(unittest.TestCase):
    def test_codex_uses_window_duration_and_correct_bucket(self):
        result = probe.normalize('codex', {
            'accountId': 'must-not-be-saved',
            'rateLimits': {'primary': {'usedPercent': 99, 'windowDurationMins': 300}},
            'rateLimitsByLimitId': {'codex': {
                'primary': {'usedPercent': 10, 'windowDurationMins': 10080, 'resetsAt': 1800000000},
                'secondary': {'usedPercent': 0, 'windowDurationMins': 300, 'resetsAt': 1800000001}}}})
        self.assertEqual(result['windows']['five_hour']['remainingPercent'], 100)
        self.assertEqual(result['windows']['seven_day']['remainingPercent'], 90)
        self.assertNotIn('must-not-be-saved', json.dumps(result))

    def test_unknown_duration_is_not_labelled_five_hour(self):
        result = probe.normalize('codex', {'rateLimits': {
            'primary': {'usedPercent': 5, 'windowDurationMins': 15}}})
        self.assertNotIn('five_hour', result['windows'])
        self.assertIn('primary', result['windows'])

    def test_missing_invalid_and_zero_are_distinct(self):
        result = probe.normalize('claude', {'rate_limits': {
            'five_hour': {'used_percentage': 0}, 'seven_day': {'used_percentage': True}}})
        self.assertEqual(result['windows']['five_hour']['remainingPercent'], 100)
        self.assertIsNone(result['windows']['seven_day']['remainingPercent'])
        self.assertEqual(probe.normalize('claude', {})['windows'], {})
        for invalid in (float('nan'), float('inf'), -1, 101, '5'):
            self.assertIsNone(probe.number(invalid, high=100))

    def test_statusline_discards_identity_and_transcript(self):
        result = probe.normalize('antigravity', {
            'email': 'private@example.com', 'transcript_path': 'private-path',
            'quota': {'gemini-weekly': {'remaining_fraction': 0.25, 'reset_time': '2026-11-01T12:00:00Z'}}})
        self.assertEqual(result['windows']['gemini-weekly']['remainingPercent'], 25)
        self.assertNotIn('private', json.dumps(result))

    def test_antigravity_requires_separate_argon_and_no_inference(self):
        envelope = {'status': 'SUCCESS', 'num_turns': 0, 'usage': {'total_tokens': 0},
                    'command': {'name': 'usage', 'data': {'groups': [{'buckets': [
                        {'id': key, 'remaining_fraction': fraction, 'reset_time': '2026-11-01T12:00:00Z'}
                        for key, fraction in zip(probe.ANTIGRAVITY_BUCKETS.values(), [1, 0.5, 0.25])]}]}}}
        result = probe.parse_antigravity_usage(envelope)
        self.assertEqual(result['windows']['gemini-argon-wtu-weekly']['remainingPercent'], 25)
        envelope['command']['data']['groups'][0]['buckets'].pop()
        with self.assertRaises(RuntimeError):
            probe.parse_antigravity_usage(envelope)
        envelope['num_turns'] = 1
        with self.assertRaises(RuntimeError):
            probe.parse_antigravity_usage(envelope)

    def test_claude_local_command_preserves_reset_timezone_without_guessing_year(self):
        envelope = {'is_error': False, 'local_command': 'usage', 'num_turns': 0, 'total_cost_usd': 0,
                    'result': 'Current session: 50% used · resets Oct 31, 4:10am (Europe/Berlin)\n'
                              'Current week (all models): 28% used · resets Nov 5, 10pm (Europe/Berlin)\n'
                              'Top MCP servers: private-server 99%'}
        result = probe.parse_claude_usage(envelope)
        self.assertEqual(result['windows']['seven_day']['remainingPercent'], 72)
        self.assertEqual(result['windows']['five_hour']['resetsText'], 'Oct 31, 4:10am (Europe/Berlin)')
        self.assertIsNone(result['windows']['five_hour']['resetsAt'])
        self.assertNotIn('private-server', json.dumps(result))
        envelope['result'] += '\nShowing last-known usage'
        with self.assertRaises(RuntimeError):
            probe.parse_claude_usage(envelope)

    def test_expired_observation_does_not_claim_quota_has_refilled(self):
        value = probe.window(remaining=15, reset=100)
        with patch('usage_probe.time.time', return_value=200):
            self.assertIn('expired', probe.describe(value, 90))

    def test_naive_iso_timestamp_is_not_assigned_machine_timezone(self):
        self.assertIsNone(probe.timestamp('2026-11-01T12:00:00'))
        self.assertIsNotNone(probe.timestamp('2026-11-01T12:00:00Z'))


if __name__ == '__main__':
    unittest.main()
