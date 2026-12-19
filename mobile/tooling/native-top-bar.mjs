// iOS Maestro lists an element under the shell's sticky top bar as fully visible, so a centring
// search returns at once and the tap lands on the bar (its Menu opens the drawer). Maestro's `below`
// compares top edges, and the shell's scroll viewport (`branch-content`) starts where the bar ends:
// while the target's top is not below the viewport's top, the content is dragged down a little.

/** Commands that bring `id` out from under the top bar before it is tapped. */
export function clearTopBar(id, times = 3) {
  return {
    runFlow: {
      when: { visible: { id: 'branch-content' } },
      commands: [
        {
          repeat: {
            while: { notVisible: { id, below: { id: 'branch-content' } } },
            times,
            commands: [
              { swipe: { start: '50%, 40%', end: '50%, 60%', duration: 400 } },
              { waitForAnimationToEnd: { timeout: 2000 } },
            ],
          },
        },
      ],
    },
  };
}

/**
 * A receipt the screen renders at its top, after a press at the bottom of a long form: iOS does
 * not move the page, so the receipt is searched upward (and waited for) from where the press was.
 */
export function receiptAbove(id, timeout = 60000) {
  return { scrollUntilVisible: { element: { id }, direction: 'UP', timeout } };
}
