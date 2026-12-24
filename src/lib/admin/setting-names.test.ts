/**
 * Tests for the readable setting names and group titles.
 */
import { describe, expect, it } from 'vitest';

import { groupTitle, settingName } from './setting-names';

describe('setting names', () => {
  it('names the keys the copy specification lists', () => {
    expect(settingName('storage.cache.max_bytes')).toBe('Cache size limit');
    expect(settingName('prefetch.lookahead')).toBe('Songs to prefetch');
    expect(settingName('upgrades.schedule')).toBe('Upgrade schedule (cron)');
    expect(settingName('upgrades.max_per_run')).toBe('Songs to upgrade per night');
    expect(settingName('upgrades.include_cached')).toBe('Also upgrade cached songs');
    expect(settingName('lyrics.timeout_ms')).toBe('Lyrics lookup time limit');
    expect(settingName('lyrics.retry_after_hours')).toBe(
      'Hours before asking again for missing lyrics'
    );
    expect(settingName('auth.login_rate_limit_per_minute')).toBe(
      'Failed sign-ins allowed per minute'
    );
    expect(settingName('acquisition.fast_start.enabled')).toBe('Start playing while downloading');
    expect(settingName('acquisition.fast_start.instance')).toBe('Fast-start download service');
    expect(settingName('acquisition.fast_start.when')).toBe('When to start playing early');
    expect(settingName('acquisition.fast_start.eta_threshold_secs')).toBe(
      'Longest wait before starting early'
    );
  });

  it('humanises a key the specification does not name yet', () => {
    expect(settingName('server.future_limit')).toBe('Future limit');
    expect(settingName('future_key')).toBe('Future key');
  });

  it('keeps the name of a key with dots in its leaf segment', () => {
    expect(settingName('acquisition.poll_interval_ms.interactive')).toBe(
      'Download check interval, playing'
    );
  });
});

describe('group titles', () => {
  it('capitalises the first segment of the keys', () => {
    expect(groupTitle('storage')).toBe('Storage');
    expect(groupTitle('uploads')).toBe('Uploads');
  });
});
