import assert from 'node:assert/strict';

const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const text = /\S/;
const membership = { branchId: id, memberId: id, userId: id };
const existingInvitation = {
  'exact-memberships': [membership, membership],
  'consumed-invitation': { invitationId: id, messageId: text, status: 409 },
};
const schemas = {
  'A01-profile-branch': { 'persisted-profile': { userId: id, role: 'Manager', name: text } },
  'A01-profile-identity': {
    'identity-only-profile': {
      userId: id,
      hasPassword: true,
      isPlatformOperator: true,
      branches: 0,
    },
  },
  'A02-known': { 'mail-captured': { messageId: text, purpose: 'reset-password' } },
  'A02-unknown': { 'no-mail': { status: 200, messageCount: 0 } },
  'A03-reset': { 'old-refresh-rejected': { status: 401, messageId: text } },
  'A03-used-and-wrong-purpose': {
    'purpose-isolated': {
      resetMessageId: text,
      originalReset: 204,
      invitationMessageId: text,
      invitationPreview: 200,
    },
  },
  'A05-register': {
    'membership-active': { memberId: id, role: 'Member', active: true, messageId: text },
    'operator-link': { operatorId: id, userId: id, branchId: id },
    'cashier-proposal': { status: 200, accountId: id },
  },
  'A06-branch-change': existingInvitation,
  'A06-existing': existingInvitation,
  'A06-mismatch': existingInvitation,
  'A07-decline': {
    'declined-without-membership': { invitationId: id, messageId: text, status: 'Declined' },
  },
  'A08-new-link': { 'captured-purposes': { invitation: text, 'reset-password': text } },
  'A08-untrusted': { 'pending-invitation': { invitationId: id, messageId: text, status: 200 } },
  'A09-cancel-unavailable': {
    alternatives: { userId: id, memberCount: 1, mode: 'provider-fixture' },
  },
  'A09-not-configured': { 'provider-mode': { kind: 'native-unconfigured' } },
  'A10-existing-google': {
    'existing-google-member': { userId: id, memberId: id, hasPassword: false },
  },
  'A10-invalid-claims': { 'pending-invitation': { id, membersFound: 0, previewStatus: 200 } },
  'A10-invite-google': { 'member-created': { memberId: id, role: 'Member', messageId: text } },
  'A11-password-proof': { 'existing-member': { memberId: id, userId: id, active: true } },
  'A12-guided-new': {
    'guided-employee': {
      operatorId: id,
      userId: id,
      memberId: id,
      terminalId: id,
      tabId: id,
      invitationId: id,
      messageId: text,
    },
  },
  'A13-reentry': { 'existing-operator': { operatorId: id, userId: null, accountIds: [id] } },
  'A13-unlinked-existing': { 'existing-operator': { operatorId: id, userId: id, accountIds: [] } },
  'A14-offboard-all': {
    'membership-inactive': { userId: id, branchId: id, active: false },
    'operator-inactive': {
      operatorId: id,
      active: false,
      grantStatus: (value) => value === 404 || value === 200,
    },
    'old-token-rejected': { status: 401 },
  },
  'A15-keep-or-no-login': { kept: { operatorId: id, accountId: id, removedMembershipId: id } },
  'A15-refusals': { protection: { managerId: id, adminId: id, soleAdminId: id } },
  'A17-own-request': {
    'pending-request': { requestId: id, userId: id, count: 1 },
    'resolved-request': { requestId: id, operatorId: id, status: 'Resolved' },
  },
  'A18-open-return': { opening: { accountId: id, isMissing: true, activeSessionId: null } },
  'A18-setup-status': { setup: { terminalId: id, tabId: id, operatorId: id, grants: 1 } },
  'A19-authority-change': {
    scope: { memberId: id, before: 'Manager', after: 'Member', operatorCreated: false },
  },
};

function check(value, expected, label) {
  if (expected instanceof RegExp) {
    assert.ok(typeof value === 'string' && expected.test(value), label);
  } else if (typeof expected === 'function') {
    assert.ok(expected(value), label);
  } else if (Array.isArray(expected)) {
    assert.ok(Array.isArray(value) && value.length === expected.length, label);
    expected.forEach((entry, index) => check(value[index], entry, `${label}[${index}]`));
  } else if (expected && typeof expected === 'object') {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), label);
    assert.deepEqual(Object.keys(value).sort(), Object.keys(expected).sort(), label);
    for (const [key, entry] of Object.entries(expected))
      check(value[key], entry, `${label}.${key}`);
  } else {
    assert.ok(value === expected, label);
  }
}

export function verifyAccountReadback(name, definition, readback, flow, platform) {
  if (definition.verifyReadback) {
    definition.verifyReadback(readback, flow, platform);
    return;
  }
  const schema = schemas[name];
  assert.ok(schema, `No readback assertions for ${name}`);
  check(readback, schema, name);
  if (schema === existingInvitation) {
    const [previous, invited] = readback['exact-memberships'];
    assert.notEqual(previous.branchId, invited.branchId);
    assert.equal(previous.userId, invited.userId);
  }
  if (name === 'A17-own-request')
    assert.equal(readback['pending-request'].requestId, readback['resolved-request'].requestId);
  const accounts = readback['guided-employee'] ?? readback.setup;
  if (accounts) assert.notEqual(accounts.terminalId, accounts.tabId);
}
