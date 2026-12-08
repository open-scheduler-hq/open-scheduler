/** `TimeZoneField` (part H1 plan, Task 1): the zones `Intl` knows, the browser's by default, and a saved one kept. */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TimeZoneField } from '../src/admin/time-zone';
import { I18nProvider } from '../src/i18n/provider';

function field(props: Parameters<typeof TimeZoneField>[0]) {
  render(
    <I18nProvider tag="en">
      <TimeZoneField {...props} />
    </I18nProvider>,
  );
  return screen.getByLabelText('Time zone') as HTMLSelectElement;
}

afterEach(() => vi.restoreAllMocks());

describe('TimeZoneField', () => {
  it('chooses the browser’s zone by default and offers UTC', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...new Intl.DateTimeFormat().resolvedOptions(),
      timeZone: 'Europe/Berlin',
    });
    const select = field({ name: 'time_zone', label: 'Time zone' });
    expect(select.value).toBe('Europe/Berlin');
    expect([...select.options].map((option) => option.value)).toContain('UTC');
    expect([...select.options].map((option) => option.value)).toContain('America/New_York');
  });

  it('adds an empty first choice to inherit', () => {
    const select = field({
      name: 'time_zone',
      label: 'Time zone',
      inherit: 'Inherit from the parent',
      defaultValue: null,
    });
    expect([select.options[0]?.value, select.options[0]?.text, select.value]).toEqual([
      '',
      'Inherit from the parent',
      '',
    ]);
  });

  it('keeps a saved zone Intl doesn’t list', () => {
    const select = field({ name: 'time_zone', label: 'Time zone', defaultValue: 'Etc/GMT+5' });
    expect(select.value).toBe('Etc/GMT+5');
  });
});
