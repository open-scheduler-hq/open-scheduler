/** Inviting a selection from People (M10 spec §4.2): requests of 100 at most, one after another, answers added up. */
import { describe, expect, it } from 'vitest';
import { INVITE_CHUNK, invitePeople } from '../src/people/invite';
import { fakeApi, json, refused } from './fake-api';
import { clientsFor } from './people';

const ids = (count: number) => Array.from({ length: count }, (_, index) => `p-${index}`);

describe('invitePeople', () => {
  it('sends a large selection in hundreds and adds the answers up', async () => {
    const sent: string[][] = [];
    const api = fakeApi({
      'POST /api/app/v1/organization/people-invitations': (request) => {
        const chosen = (request.body as { person_ids: string[] }).person_ids;
        sent.push(chosen);
        return sent.length === 1
          ? json({ invited: chosen.map((id) => ({ person_id: id, invitation_id: `i-${id}` })), skipped: [] })
          : json({ invited: [], skipped: chosen.map((id) => ({ person_id: id, reason: 'limit' })) });
      },
    });
    const answer = await invitePeople(clientsFor(api).app, ids(150));
    expect(INVITE_CHUNK).toBe(100);
    expect(sent.map((chunk) => chunk.length)).toEqual([100, 50]);
    expect(sent.flat()).toEqual(ids(150));
    expect(answer.invited).toHaveLength(100);
    expect(answer.skipped.map((item) => item.reason)).toEqual(Array(50).fill('limit'));
  });

  it('stops at a refusal, keeping what was invited before it', async () => {
    let calls = 0;
    const api = fakeApi({
      'POST /api/app/v1/organization/people-invitations': (request) => {
        calls += 1;
        if (calls === 2) return refused(403, 'forbidden');
        const chosen = (request.body as { person_ids: string[] }).person_ids;
        return json({ invited: chosen.map((id) => ({ person_id: id, invitation_id: `i-${id}` })), skipped: [] });
      },
    });
    const answer = await invitePeople(clientsFor(api).app, ids(250));
    expect(calls).toBe(2);
    expect(answer.invited).toHaveLength(100);
    expect(answer.problem?.code).toBe('forbidden');
    expect(answer.unsent).toEqual(ids(250).slice(100));
  });
});
