// @vitest-environment happy-dom
/**
 * The list's rows as its store holds them (review I2): a tentative booking's row is hatched through the record's `cls`,
 * and a row made firm clears it, since a record's `set` keeps what it isn't given.
 */
import { Store } from '@bryntum/core-community';
import type { ListRow } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import { storeRow } from '../src/list-rows';

const row = (tentative: boolean) => ({ id: 'b1', tentative, fields: { ticket: 'APO-7' } }) as unknown as ListRow;

describe('a list row in the store', () => {
  it('carries the hatch while tentative, the custom fields as columns, and clears the hatch once firm', () => {
    expect(storeRow(row(true), ['ticket', 'gone'])).toMatchObject({
      cls: 'os-tentative',
      field_ticket: 'APO-7',
      field_gone: '',
    });
    const store = new Store({ fields: ['id', 'tentative', 'cls'], data: [storeRow(row(true), [])] });
    const record = store.getById('b1') as unknown as { set(data: object): void; get(name: string): unknown };
    record.set(storeRow(row(false), []));
    expect(record.get('cls')).not.toBe('os-tentative');
  });
});
