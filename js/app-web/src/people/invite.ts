/**
 * Inviting people from People (M10 spec §4.2): the app's route takes 100 people at most, so a larger selection goes
 * in requests of 100, one after another, and their answers are added up. A refusal stops the rest: what was invited
 * before it stays invited, and the people not yet sent are returned with the problem.
 */
import type { Problem } from '@open-scheduler/core';
import type { AppClient } from '../api/clients';
import { problemOf, unwrap } from '../api/problems';
import type { PeopleInvitationsOut } from '../api/types';

export const INVITE_CHUNK = 100;

export interface Invited {
  invited: PeopleInvitationsOut['invited'];
  skipped: PeopleInvitationsOut['skipped'];
  /** The refusal that stopped the rest, if any. */
  problem: Problem | null;
  /** The people not sent because of it. */
  unsent: string[];
}

export async function invitePeople(app: AppClient, ids: readonly string[]): Promise<Invited> {
  const answer: Invited = { invited: [], skipped: [], problem: null, unsent: [] };
  for (let from = 0; from < ids.length; from += INVITE_CHUNK) {
    const chunk = ids.slice(from, from + INVITE_CHUNK);
    try {
      const got = await unwrap(app.POST('/v1/organization/people-invitations', { body: { person_ids: chunk } }));
      answer.invited.push(...got.invited);
      answer.skipped.push(...got.skipped);
    } catch (error) {
      answer.problem = problemOf(error).problem;
      answer.unsent = ids.slice(from);
      break;
    }
  }
  return answer;
}
