import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Calendar } from '../src/calendar';
import { BookingForm, BookingList, Timeline } from '../src/index';

// On the server the elements are never imported: they need a browser.
vi.mock('@open-scheduler/elements', () => {
  throw new Error('imported on the server');
});
vi.mock('@open-scheduler/elements/calendar', () => {
  throw new Error('imported on the server');
});

it('renders each bare tag on the server, its attributes left to the browser', () => {
  expect(renderToString(createElement(Timeline, { apiBase: '/s', workspace: 'w', locale: 'de' }))).toBe(
    '<os-timeline></os-timeline>',
  );
  expect(renderToString(createElement(BookingList, { workspace: 'w', status: 'requested' }))).toBe(
    '<os-list></os-list>',
  );
  expect(renderToString(createElement(BookingForm, { workspace: 'w' }))).toBe('<os-booking-form></os-booking-form>');
  expect(renderToString(createElement(Calendar, { workspace: 'w' }))).toBe('<os-calendar></os-calendar>');
  expect(renderToString(createElement(Timeline, { id: 'plan', className: 'wide' }))).toBe(
    '<os-timeline id="plan" class="wide"></os-timeline>',
  );
});
