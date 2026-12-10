import { describe, expect, it } from 'vitest';
import { LIST_ATTRIBUTES, listSorters, readListOptions } from '../src/list-options';

function reader(attributes: Record<string, string>) {
  return (name: string) => attributes[name] ?? null;
}

const REQUIRED = { 'api-base': '/scheduler', workspace: 'w1' };

describe('readListOptions', () => {
  it('needs api-base and workspace, and defaults everything else', () => {
    expect(readListOptions(reader(REQUIRED))).toEqual({
      options: {
        apiBase: '/scheduler',
        workspaceId: 'w1',
        locale: 'en',
        theme: 'light',
        credentials: 'same-origin',
        timeZone: null,
        live: true,
        controls: true,
        from: null,
        to: null,
        status: null,
        mine: false,
        sort: null,
      },
    });
  });

  it('names the required attributes that are missing or blank', () => {
    expect(readListOptions(reader({}))).toEqual({ missing: ['api-base', 'workspace'] });
    expect(readListOptions(reader({ 'api-base': ' ', workspace: 'w1' }))).toEqual({ missing: ['api-base'] });
  });

  it('reads every attribute', () => {
    const attributes = {
      'api-base': ' https://api.example.com/scheduler ',
      workspace: ' w1 ',
      locale: 'de-AT',
      theme: 'dark',
      credentials: 'include',
      'time-zone': ' Asia/Kolkata ',
      live: 'off',
      controls: 'false',
      from: ' 2027-01-01 ',
      to: '2027-01-31',
      status: ' Requested ',
      mine: '',
      sort: ' typeName, resources ',
    };
    expect(readListOptions(reader(attributes))).toEqual({
      options: {
        apiBase: 'https://api.example.com/scheduler',
        workspaceId: 'w1',
        locale: 'de-AT', // the whole tag (M5 spec §15.1)
        theme: 'dark',
        credentials: 'include',
        timeZone: 'Asia/Kolkata',
        live: false,
        controls: false,
        from: '2027-01-01',
        to: '2027-01-31',
        status: 'requested',
        mine: true,
        sort: ['typeName', 'resources'],
      },
    });
  });

  it('reads `sort` as a comma list of column ids; empty is none (M8 part G decision 17)', () => {
    const sort = (value: string | undefined) => {
      const result = readListOptions(reader(value === undefined ? REQUIRED : { ...REQUIRED, sort: value }));
      return 'options' in result ? result.options.sort : undefined;
    };
    expect([sort(undefined), sort(''), sort(' , '), sort('start'), sort('typeName,,resources')]).toEqual([
      null,
      null,
      null,
      ['start'],
      ['typeName', 'resources'],
    ]);
  });

  it("makes the Grid's sorters from the column ids, each ascending, skipping unknown ones", () => {
    const columns = [
      { id: 'typeName', field: 'typeName' },
      { id: 'resources', field: 'resourceNames' },
      { id: 'start', field: 'start' },
    ];
    expect(listSorters(['typeName', 'nope', 'resources'], columns)).toEqual([
      { field: 'typeName', ascending: true },
      { field: 'resourceNames', ascending: true },
    ]);
    expect(listSorters(null, columns)).toEqual([{ field: 'start', ascending: true }]);
    expect(listSorters(['nope'], columns)).toEqual([{ field: 'start', ascending: true }]);
  });

  it('takes `status` as requested, confirmed or overdue (M8 part D decision 29)', () => {
    const status = (value: string) => {
      const result = readListOptions(reader({ ...REQUIRED, status: value }));
      return 'options' in result ? result.options.status : undefined;
    };
    expect([
      status('requested'),
      status('confirmed'),
      status(' Overdue '),
      status('declined'),
      status('all'),
      status(''),
    ]).toEqual(['requested', 'confirmed', 'overdue', null, null, null]);
  });

  it('reads `mine` as a boolean attribute: present is on, unless false or off', () => {
    const mine = (value: string | undefined) => {
      const result = readListOptions(reader(value === undefined ? REQUIRED : { ...REQUIRED, mine: value }));
      return 'options' in result ? result.options.mine : undefined;
    };
    expect([mine(undefined), mine(''), mine('mine'), mine('true'), mine('false'), mine('OFF')]).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it('keeps `from` and `to` as written, for the window to read', () => {
    const result = readListOptions(reader({ ...REQUIRED, from: 'soon', to: '' }));
    expect('options' in result && [result.options.from, result.options.to]).toEqual(['soon', null]);
  });

  it('observes each attribute it reads', () => {
    expect([...LIST_ATTRIBUTES].sort()).toEqual(
      [
        'api-base',
        'controls',
        'credentials',
        'from',
        'live',
        'locale',
        'theme',
        'mine',
        'sort',
        'status',
        'time-zone',
        'to',
        'workspace',
      ].sort(),
    );
  });
});
