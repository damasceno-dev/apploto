export const id = (value) => ({ id: value });
export const label = (text) => ({ text });
export const see = (selector, assertion) => ({
  extendedWaitUntil: {
    visible: selector,
    timeout: 30000,
    ...(assertion ? { label: assertion } : {}),
  },
});
export const tap = (selector) => ({ tapOn: selector });
export const input = (selector, value) => [tap(selector), { inputText: value }];
export const hide = { hideKeyboard: {} };
export const scrollTo = (selector) => ({
  scrollUntilVisible: { element: selector, direction: 'DOWN', timeout: 23000 },
});
// iOS counts a control in the clipped strip above the home indicator as visible, but a tap there
// misses it. Bring the control up the screen before tapping.
export const reveal = (selector, platform) => ({
  scrollUntilVisible: {
    ...scrollTo(selector).scrollUntilVisible,
    ...(platform === 'ios' ? { centerElement: true } : {}),
  },
});
export const iosDismissSavePassword = { tapOn: { text: 'Not Now', optional: true } };
export const open = (mail) => ({
  openLink: { link: `lotero://${mail.purpose}#token=${mail.token}` },
});
export const signOut = [tap(id('session-menu')), scrollTo(id('logout')), tap(id('logout'))];
export const login = (email, password, platform) => [
  see(id('login-email')),
  ...input(id('login-email'), email),
  ...input(id('login-password'), password),
  ...(platform === 'ios'
    ? [tap(id('^Go:?$')), iosDismissSavePassword]
    : [hide, tap(id('login-submit'))]),
];
