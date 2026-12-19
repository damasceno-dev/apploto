// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@loto/api';
import { EditorDialog, useAdminCommand } from '@/components/admin/admin-kit';

const state = vi.hoisted(() => ({ paused: false, invalidate: vi.fn(async () => undefined) }));
vi.mock('@/client/session/session-provider', () => ({
  scopeExitEvent: 'admin-scope-exit',
  useSession: () => ({ writesPaused: state.paused }),
}));
vi.mock('@/client/query/scoped-query-provider', () => ({ useScopedApiClient: () => ({}) }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: state.invalidate }),
}));
vi.mock('@/components/reports/report-kit', () => ({ ReadFailure: null, UpdatingNote: null }));
beforeEach(() => {
  state.paused = false;
  vi.clearAllMocks();
});
afterEach(cleanup);

const send = vi.fn();
const verify = vi.fn();
const done = vi.fn();
const close = vi.fn();
function Editor() {
  const command = useAdminCommand();
  const [name, setName] = useState('');
  return (
    <EditorDialog
      title="Novo"
      command={command}
      dirty={name !== ''}
      onSave={() => void command.run(send, { verify, done })}
      onClose={close}
    >
      <input aria-label="Nome" value={name} onChange={(event) => setName(event.target.value)} />
    </EditorDialog>
  );
}
const lost = () =>
  new ApiError({ kind: 'network', status: null, errorMessages: [], dispatched: true } as never);
const refused = (status: number, message: string) =>
  new ApiError({ kind: 'http', status, errorMessages: [message], dispatched: true } as never);
const button = (name: string) => screen.getByRole('button', { name, hidden: true });
const type = () =>
  fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Digitado' } });
const click = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });

it('keeps the typed value after a refusal, shows the server message and allows a new save', async () => {
  send
    .mockRejectedValueOnce(refused(409, 'Conflito do servidor.'))
    .mockResolvedValueOnce({ data: 1 });
  render(<Editor />);
  type();
  await click('Salvar');
  expect(screen.getByText('Conflito do servidor.')).toBeTruthy();
  expect((screen.getByLabelText('Nome') as HTMLInputElement).value).toBe('Digitado');
  expect(done).not.toHaveBeenCalled();
  await click('Salvar');
  expect(send).toHaveBeenCalledTimes(2);
  expect(done).toHaveBeenCalledExactlyOnceWith({ data: 1 });
});

it('never resends a lost response: a reading that shows the record confirms it', async () => {
  send.mockRejectedValue(lost());
  verify.mockRejectedValueOnce(lost()).mockResolvedValueOnce(true);
  render(<Editor />);
  type();
  await click('Salvar');
  expect(screen.getByText('Resultado não confirmado')).toBeTruthy();
  await click('Salvar');
  expect(send).toHaveBeenCalledTimes(1);
  await click('Verificar o resultado');
  expect(screen.getByText(/Não foi possível ler os dados agora/)).toBeTruthy();
  await click('Salvar');
  expect(send).toHaveBeenCalledTimes(1);
  await click('Verificar o resultado');
  expect(done).toHaveBeenCalledExactlyOnceWith(null);
  expect(send).toHaveBeenCalledTimes(1);
});

it('releases the save only after a reading proves the change is absent', async () => {
  send.mockRejectedValueOnce(lost()).mockResolvedValueOnce({ data: 2 });
  verify.mockResolvedValueOnce(false);
  render(<Editor />);
  type();
  await click('Salvar');
  await click('Verificar o resultado');
  expect(screen.getByText('A leitura atual não mostra esta alteração.')).toBeTruthy();
  expect(send).toHaveBeenCalledTimes(1);
  await click('Salvar');
  expect(send).toHaveBeenCalledTimes(2);
  expect(done).toHaveBeenCalledExactlyOnceWith({ data: 2 });
});

it('sends nothing while the session is paused and ignores an answer after leaving the scope', async () => {
  state.paused = true;
  const view = render(<Editor />);
  type();
  await click('Salvar');
  expect(send).not.toHaveBeenCalled();
  state.paused = false;
  view.rerender(<Editor />);
  let answer: (value: unknown) => void = () => undefined;
  send.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await click('Salvar');
  act(() => {
    window.dispatchEvent(new Event('admin-scope-exit'));
  });
  await act(async () => answer({ data: 3 }));
  expect(done).not.toHaveBeenCalled();
});

it('asks before discarding typed input', async () => {
  render(<Editor />);
  type();
  await click('Cancelar');
  expect(close).not.toHaveBeenCalled();
  await click('Continuar editando');
  expect((screen.getByLabelText('Nome') as HTMLInputElement).value).toBe('Digitado');
  await click('Cancelar');
  await click('Descartar e fechar');
  expect(close).toHaveBeenCalledTimes(1);
});

it('dismisses the message of a finished attempt, but never an unconfirmed result', async () => {
  function Probe() {
    const command = useAdminCommand();
    return (
      <>
        <button onClick={() => void command.run(send, { verify, done })}>Enviar</button>
        <button onClick={command.dismiss}>Dispensar</button>
        <output>{command.conflict ? 'conflito' : 'sem conflito'}</output>
        {command.feedback}
      </>
    );
  }
  send.mockRejectedValueOnce(refused(409, 'Versão antiga.')).mockRejectedValueOnce(lost());
  render(<Probe />);
  await click('Enviar');
  expect(screen.getByText('Versão antiga.')).toBeTruthy();
  expect(screen.getByText('conflito')).toBeTruthy();
  await click('Dispensar');
  expect(screen.queryByText('Versão antiga.')).toBeNull();
  expect(screen.getByText('sem conflito')).toBeTruthy();
  await click('Enviar');
  await click('Dispensar');
  expect(screen.getByText('Resultado não confirmado')).toBeTruthy();
});

it('sends nothing when the reading taken just before the send fails', async () => {
  const before = vi.fn().mockRejectedValueOnce(lost()).mockResolvedValueOnce(undefined);
  function Probe() {
    const command = useAdminCommand();
    return (
      <>
        <button onClick={() => void command.run(send, { before, verify, done })}>Enviar</button>
        {command.feedback}
      </>
    );
  }
  send.mockResolvedValueOnce({ data: 4 });
  render(<Probe />);
  await click('Enviar');
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText('Nada foi enviado. Verifique a conexão e tente novamente.')).toBeTruthy();
  await click('Enviar');
  expect(done).toHaveBeenCalledExactlyOnceWith({ data: 4 });
});
