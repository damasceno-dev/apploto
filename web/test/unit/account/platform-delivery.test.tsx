// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResponseOperatedOnboardingJson } from '@loto/api';
import { OnboardingResult } from '@/components/platform/platform';

const { readOnboarding } = vi.hoisted(() => ({ readOnboarding: vi.fn() }));
vi.mock('@loto/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@loto/api')>();
  return { ...actual, getPlatformOnboardingRequestId: readOnboarding };
});
vi.mock('@/client/query/scoped-query-provider', () => ({ useScopedApiClient: () => ({}) }));

const pendingOnboarding: ResponseOperatedOnboardingJson = {
  requestId: '11111111-1111-4111-8111-111111111111',
  branchId: '22222222-2222-4222-8222-222222222222',
  branchName: 'Lotérica Centro',
  ownerEmail: 'dono@example.invalid',
  ownerInvitationId: '33333333-3333-4333-8333-333333333333',
  ownerInvitationStatus: 'Pending',
  deliveryStatus: 'Pending',
  recipientErased: false,
  expiresAt: '2027-01-03T12:00:00Z',
  createdAt: '2026-12-31T12:00:00Z',
};

beforeEach(() => {
  readOnboarding.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('OnboardingResult pending mail delivery notice', () => {
  it('shows pending notice and updates to Sent when Atualizar envio succeeds', async () => {
    readOnboarding.mockResolvedValueOnce({
      data: { ...pendingOnboarding, deliveryStatus: 'Sent' },
    });

    render(<OnboardingResult onboarding={pendingOnboarding} onBack={vi.fn()} />);

    expect(screen.getByText('O envio do convite está em andamento.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar envio' }));

    await waitFor(() => {
      expect(screen.queryByText('O envio do convite está em andamento.')).toBeNull();
    });
    expect(readOnboarding).toHaveBeenCalledWith(pendingOnboarding.requestId, { client: {} });
  });

  it('handles refresh errors cleanly and shows FailureNotice', async () => {
    readOnboarding.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(<OnboardingResult onboarding={pendingOnboarding} onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Atualizar envio' }));

    await waitFor(() => {
      expect(
        screen.getByText('Nada foi enviado. Verifique a conexão e tente novamente.'),
      ).toBeTruthy();
    });
  });
});
