import { describe, expect, it } from 'vitest';
import { createTranslator, waitingFor, waitingText } from '../src';

const STAGES = {
  approval: 'required',
  approval_stages: [
    { key: 'lead', label: 'Team lead', approvers: { field: 'manager' } },
    { key: 'hr', label: 'HR', approvers: { permission: 'booking.approve' } },
  ],
} as const;

describe('waitingFor (M8 spec §3.5)', () => {
  it('names the stage a request waits at, and where it is among the stages', () => {
    expect(waitingFor({ status: 'requested', approval_stage: 'lead' }, STAGES)).toEqual({
      label: 'Team lead',
      index: 1,
      count: 2,
    });
    expect(waitingFor({ status: 'requested', approval_stage: 'hr' }, STAGES)).toEqual({
      label: 'HR',
      index: 2,
      count: 2,
    });
  });

  it('reads a key gone from the type as its first stage, as the server does', () => {
    expect(waitingFor({ status: 'requested', approval_stage: 'gone' }, STAGES)?.index).toBe(1);
    expect(waitingFor({ status: 'requested', approval_stage: null }, STAGES)?.label).toBe('Team lead');
  });

  it('is null for a type without explicit stages, an unknown type, or a booking that is not a request', () => {
    expect(
      waitingFor({ status: 'requested', approval_stage: 'approval' }, { approval: 'required', approval_stages: [] }),
    ).toBeNull();
    expect(waitingFor({ status: 'requested', approval_stage: 'lead' }, undefined)).toBeNull();
    expect(waitingFor({ status: 'confirmed', approval_stage: null }, STAGES)).toBeNull();
    expect(waitingFor({ status: 'requested', approval_stage: 'lead' }, { ...STAGES, approval: 'none' })).toBeNull();
  });

  it('names the stage a series waits at: a series has no status, only its stage (review I5)', () => {
    expect(waitingFor({ approval_stage: 'hr' }, STAGES)).toEqual({ label: 'HR', index: 2, count: 2 });
    expect(waitingFor({ approval_stage: null }, STAGES)).toBeNull(); // nothing of it waits
  });

  it('says it in English and German', () => {
    const waiting = waitingFor({ status: 'requested', approval_stage: 'lead' }, STAGES);
    expect(waitingText(waiting, createTranslator('en').t)).toBe('Waiting for: Team lead (1 of 2)');
    expect(waitingText(waiting, createTranslator('de').t)).toBe('Wartet auf: Team lead (1 von 2)');
    expect(waitingText(null, createTranslator('en').t)).toBe('');
    expect(waitingText(waiting, createTranslator('en-XA').t)).toBe('⟦Waiting for: Team lead (1 of 2)⟧');
  });

  it('has the history line for a substitute in both languages', () => {
    expect(createTranslator('en').t('ui.history.on_behalf_of', { name: 'Carol' })).toBe('Acting for Carol');
    expect(createTranslator('de').t('ui.history.on_behalf_of', { name: 'Carol' })).toBe('In Vertretung für Carol');
  });
});
