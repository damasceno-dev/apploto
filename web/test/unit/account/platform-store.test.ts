import { describe, expect, it } from 'vitest';
import { emptyWizard, stepProblems, toRequest } from '@/components/platform/platform-store';

describe('Nova lotérica wizard input', () => {
  it('builds the request with trimmed names, null optionals and terminal indexes', () => {
    const request = toRequest('11111111-1111-4111-8111-111111111111', {
      ...emptyWizard,
      name: '  Lotérica Centro ',
      cnpj: '',
      phone: '(11) 99999-0000',
      terminals: [
        { name: ' Caixa 1 ', pairedTabName: '' },
        { name: 'Caixa 2', pairedTabName: 'Fiado 2' },
      ],
      products: [' Bolão '],
      operators: [{ name: 'Ana', terminals: [1] }],
      ownerEmail: ' dona@example.invalid ',
    });
    expect(request).toEqual({
      requestId: '11111111-1111-4111-8111-111111111111',
      name: 'Lotérica Centro',
      cnpj: null,
      address: null,
      phone: '(11) 99999-0000',
      ownerEmail: 'dona@example.invalid',
      terminals: [
        { name: 'Caixa 1', pairedTabName: null },
        { name: 'Caixa 2', pairedTabName: 'Fiado 2' },
      ],
      additionalProducts: ['Bolão'],
      operators: [{ name: 'Ana', terminalIndexes: [1] }],
    });
  });

  it('hints at missing names, duplicates and an invalid owner e-mail per step', () => {
    const problems = stepProblems({
      ...emptyWizard,
      terminals: [
        { name: 'Caixa', pairedTabName: 'caixa' },
        { name: '', pairedTabName: '' },
      ],
      products: ['Bolão', 'bolão'],
      operators: [
        { name: 'Ana', terminals: [] },
        { name: 'ANA', terminals: [] },
      ],
      ownerEmail: 'not-an-email',
    });
    expect(problems[0]).toEqual(['Informe o nome da lotérica.']);
    expect(problems[1]).toHaveLength(2);
    expect(problems[2]).toEqual(['Há produtos com o mesmo nome.']);
    expect(problems[3]).toEqual(['Há operadores com o mesmo nome.']);
    expect(problems[4]).toEqual(['Informe um e-mail válido para o responsável.']);
    expect(
      Object.values(
        stepProblems({ ...emptyWizard, name: 'X', ownerEmail: 'dona@example.invalid' }),
      ).flat(),
    ).toEqual([]);
  });
});
