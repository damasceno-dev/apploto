import { capabilityLinks } from '../../src/account/capability';
import {
  COMPLETION_LIFETIME_MS,
  invitationCompletion,
} from '../../src/account/invitation-completion';

const code = (c: string) => c.repeat(43);
const link = (c: string) => `lotero://invitation#token=${code(c)}`;
const kept = { branchId: 'b1', branchName: 'Filial', settleAfterSignIn: true };
/** The invitation link `c` arrives and is the one the app holds. */
const holding = (c: string) => capabilityLinks.receive(link(c), undefined, true);

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  for (const c of ['a', 'b', 'c']) invitationCompletion.delete(code(c));
  capabilityLinks.clear();
  jest.clearAllTimers();
  jest.useRealTimers();
});

it('lives while its link is held: a sign-in keeps the link, so the screen opened again has both', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  expect(invitationCompletion.get(code('a'), 'user-1')).toEqual(kept);
  expect(invitationCompletion.size()).toBe(1);
});

it("ends with its link when the native back gesture or button leaves the screen (the screen's clearPath)", () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  capabilityLinks.clearPath('/invitation');
  expect(capabilityLinks.get().active).toBeNull();
  expect(invitationCompletion.size()).toBe(0);
  expect(invitationCompletion.get(code('a'), null)).toBeUndefined();
});

it('ends with its link when the screen closes it (Voltar, accepted, declined)', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  capabilityLinks.clear();
  expect(invitationCompletion.size()).toBe(0);
});

it('ends when it is removed (branch opened, invitation declined)', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  invitationCompletion.delete(code('a'));
  expect(invitationCompletion.get(code('a'), null)).toBeUndefined();
  expect(invitationCompletion.size()).toBe(0);
});

it('is not kept for a code the app does not hold as a link', () => {
  invitationCompletion.set(code('a'), kept, null);
  expect(invitationCompletion.size()).toBe(0);
});

it('ends when another invitation link replaces its own', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  capabilityLinks.clear();
  holding('b');
  expect(invitationCompletion.get(code('a'), null)).toBeUndefined();
  expect(invitationCompletion.size()).toBe(0);
});

it('stays while another link only waits behind its own', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  capabilityLinks.receive(link('b'));
  expect(invitationCompletion.get(code('a'), null)).toEqual(kept);
});

it('ends with the lifetime the app gives a link', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  jest.advanceTimersByTime(COMPLETION_LIFETIME_MS - 1);
  expect(invitationCompletion.get(code('a'), null)).toEqual(kept);
  jest.advanceTimersByTime(1);
  expect(invitationCompletion.get(code('a'), null)).toBeUndefined();
  expect(invitationCompletion.size()).toBe(0);
});

it('keeps one completion at a time', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  invitationCompletion.set(code('c'), kept, null);
  expect(invitationCompletion.get(code('a'), null)).toBeUndefined();
  expect(invitationCompletion.size()).toBe(0);
});

it('kept while signed out, it belongs to the first account that reads it; another account ends it', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  expect(invitationCompletion.get(code('a'), 'user-1')).toEqual(kept);
  expect(invitationCompletion.get(code('a'), 'user-1')).toEqual(kept);
  expect(invitationCompletion.get(code('a'), 'user-2')).toBeUndefined();
  expect(invitationCompletion.size()).toBe(0);
});

it('kept while signed out and read by an account, signing out ends it', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  expect(invitationCompletion.get(code('a'), 'user-1')).toEqual(kept);
  expect(invitationCompletion.get(code('a'), null)).toBeUndefined();
  expect(invitationCompletion.size()).toBe(0);
});

it('read while still signed out, it stays open to the account that signs in', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, null);
  expect(invitationCompletion.get(code('a'), null)).toEqual(kept);
  expect(invitationCompletion.get(code('a'), 'user-1')).toEqual(kept);
});

it('kept for an account, it ends when another account or none is signed in', () => {
  holding('a');
  invitationCompletion.set(code('a'), kept, 'user-1');
  expect(invitationCompletion.get(code('a'), 'user-1')).toEqual(kept);
  expect(invitationCompletion.get(code('a'), 'user-2')).toBeUndefined();
  expect(invitationCompletion.size()).toBe(0);
  invitationCompletion.set(code('a'), kept, 'user-1');
  expect(invitationCompletion.get(code('a'), null)).toBeUndefined();
  expect(invitationCompletion.size()).toBe(0);
});
