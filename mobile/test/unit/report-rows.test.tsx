import { act, screen, waitFor } from '@testing-library/react-native';
import type { View } from 'react-native';
import { renderThemed } from './ui/support';

const mockScroll = jest.fn<void, [View | null | undefined]>();
jest.mock('../../src/ui/screen', () => ({
  ...jest.requireActual('../../src/ui/screen'),
  useScrollIntoView: () => mockScroll,
}));
// Imported after the mock: the rows scroll through the mocked screen context.
// eslint-disable-next-line import/first
import { ReportRow, ReportRows } from '../../src/reports/common';

function Rows({ ids, focus }: { ids: readonly string[]; focus?: string }) {
  return (
    <ReportRows focusId={focus} loaded testID="rows">
      {ids.map((id) => (
        <ReportRow key={id} id={id} testID={`row-${id}`} title={`Linha ${id}`} lines={[]} />
      ))}
    </ReportRows>
  );
}

beforeEach(() => mockScroll.mockClear());

it('a focused row already on screen is brought into view', async () => {
  renderThemed(<Rows ids={['a1', 'a2']} focus="a2" />);
  await waitFor(() => expect(mockScroll).toHaveBeenCalledTimes(1));
  expect(mockScroll.mock.calls[0]![0]).toBeTruthy();
});

it('a focused row that renders only after the next page loads is brought into view then, once', async () => {
  // The link asks for page 2 and its row; page 1 stays on screen while page 2 loads.
  const view = renderThemed(<Rows ids={['a1', 'a2']} focus="b2" />);
  await waitFor(() => expect(mockScroll).toHaveBeenCalledTimes(1));
  const fallback = mockScroll.mock.calls[0]![0];
  act(() => view.rerenderThemed(<Rows ids={['b1', 'b2']} focus="b2" />));
  await waitFor(() => expect(mockScroll).toHaveBeenCalledTimes(2));
  const reached = mockScroll.mock.calls[1]![0];
  expect(reached).toBeTruthy();
  expect(reached).not.toBe(fallback);
  expect(screen.getByTestId('row-b2')).toBeTruthy();
  // Brought into view once: later renders of the same rows leave the scroll alone.
  act(() => view.rerenderThemed(<Rows ids={['b1', 'b2', 'b3']} focus="b2" />));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(mockScroll).toHaveBeenCalledTimes(2);
});
