// @vitest-environment jsdom
// Web M8 1.9: a screen fills the shell's single page header (context, status, actions) and its
// origin; without a claim the shell's fallback stays. Lock dates read the same everywhere.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ScreenHeader,
  ScreenHeaderProvider,
  useScreenHeaderHost,
  useScreenOrigin,
} from '@/components/shell/screen-header';
import { lockDateText } from '@/lib/lock-date';

afterEach(cleanup);

function Host({ children }: { readonly children: ReactNode }) {
  const header = useScreenHeaderHost();
  return (
    <ScreenHeaderProvider registry={header.registry}>
      <header data-testid="header">
        <div data-testid="context">{header.context('Contexto da filial')}</div>
        <div data-testid="status">{header.status}</div>
        <div data-testid="actions">{header.actions}</div>
        <nav data-testid="origin">
          {header.origin?.crumbs.map((crumb) => (
            <button key={crumb.href} onClick={() => header.origin?.navigate(crumb.href)}>
              {crumb.label}
            </button>
          ))}
        </nav>
      </header>
      <main data-testid="main">{children}</main>
    </ScreenHeaderProvider>
  );
}

function Screen() {
  const [count, setCount] = useState(0);
  return (
    <>
      <ScreenHeader
        context={`Escopo ${count}`}
        status={<span>Aberto</span>}
        actions={<button onClick={() => setCount(count + 1)}>Atualizar</button>}
      />
      <p>Conteúdo</p>
    </>
  );
}

describe('ScreenHeader', () => {
  it('fills the shell header from the screen tree and keeps the screen state', () => {
    render(
      <Host>
        <Screen />
      </Host>,
    );
    expect(screen.getByTestId('context').textContent).toBe('Escopo 0');
    expect(screen.getByTestId('status').textContent).toBe('Aberto');
    expect(screen.getByTestId('main').textContent).toBe('Conteúdo');
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
    expect(screen.getByTestId('context').textContent).toBe('Escopo 1');
    expect(screen.getByTestId('actions').contains(screen.getByRole('button'))).toBe(true);
  });

  it('returns to the fallback when the screen leaves', () => {
    const view = render(
      <Host>
        <Screen />
      </Host>,
    );
    view.rerender(
      <Host>
        <p>Outra tela</p>
      </Host>,
    );
    expect(screen.getByTestId('context').textContent).toBe('Contexto da filial');
    expect(screen.getByTestId('actions').textContent).toBe('');
    expect(screen.getByTestId('status').textContent).toBe('');
  });

  it('renders in place outside the shell', () => {
    render(<Screen />);
    expect(screen.getByText('Escopo 0')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Atualizar' })).toBeTruthy();
  });

  it('supplies the origin and always navigates with the latest handler', () => {
    const first = vi.fn();
    const second = vi.fn();
    function Origin({ navigate }: { readonly navigate: (href: string) => void }) {
      useScreenOrigin([{ label: 'Fila de trabalho', href: '/f/b/gestao/fila' }], navigate);
      return null;
    }
    const view = render(
      <Host>
        <Origin navigate={first} />
      </Host>,
    );
    view.rerender(
      <Host>
        <Origin navigate={second} />
      </Host>,
    );
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Fila de trabalho' })));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('/f/b/gestao/fila');
    view.rerender(<Host>{null}</Host>);
    expect(screen.queryByRole('button', { name: 'Fila de trabalho' })).toBeNull();
  });
});

describe('lockDateText', () => {
  it('names the never-locked value and formats a lock date', () => {
    expect(lockDateText(null)).toBe('Nunca bloqueado');
    expect(lockDateText('0001-01-01T00:00:00')).toBe('Nunca bloqueado');
    expect(lockDateText('2026-11-30T00:00:00')).toBe('Data de bloqueio 30/11/2026');
  });
});
