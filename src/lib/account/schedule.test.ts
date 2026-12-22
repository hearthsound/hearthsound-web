/**
 * Tests for the playlist schedule helpers: option lists, time splitting and
 * time joining.
 */
import { describe, expect, it } from 'vitest';

import { FREQUENCY_LABELS, hourOptions, joinTime, minuteOptions, splitTime } from './schedule';

describe('playlist schedule helpers', () => {
  it('labels every frequency', () => {
    expect(FREQUENCY_LABELS).toEqual({
      hourly: 'Hourly',
      daily: 'Daily',
      weekly: 'Weekly (Mondays)',
      monthly: 'Monthly (on the 1st)',
      yearly: 'Yearly (January 1)'
    });
  });

  it('offers 24 hours from 12 AM to 11 PM', () => {
    const options = hourOptions();
    expect(options).toHaveLength(24);
    expect(options[0]).toEqual({ value: '00', label: '12 AM' });
    expect(options[11]).toEqual({ value: '11', label: '11 AM' });
    expect(options[12]).toEqual({ value: '12', label: '12 PM' });
    expect(options[23]).toEqual({ value: '23', label: '11 PM' });
  });

  it('offers every minute of the hour', () => {
    const options = minuteOptions();
    expect(options).toHaveLength(60);
    expect(options[0]).toEqual({ value: '00', label: '00' });
    expect(options[59]).toEqual({ value: '59', label: '59' });
  });

  it('splits a time into picker values', () => {
    expect(splitTime('07:45')).toEqual({ hour: '07', minute: '45' });
    expect(splitTime(null)).toEqual({ hour: '04', minute: '00' });
  });

  it('joins picker values into a time', () => {
    expect(joinTime('07', '00')).toBe('07:00');
    expect(joinTime('00', '05')).toBe('00:05');
  });
});
