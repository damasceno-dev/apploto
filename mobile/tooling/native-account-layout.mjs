import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const largestText = 'accessibility-extra-extra-extra-large';
const animationKeys = [
  'window_animation_scale',
  'transition_animation_scale',
  'animator_duration_scale',
];

export const iosKeyboardKey = '^Go:?$';

/**
 * A layout stage names its theme and, optionally, its text size: `dark` is the largest text (the
 * A22 default), `dark@default` the regular size (N07 captures both).
 */
export function stageSetting(stage) {
  const [theme, size = 'largest'] = String(stage).split('@');
  assert.ok(['light', 'dark'].includes(theme) && ['largest', 'default'].includes(size));
  return { theme, size };
}
export function layoutStages(platform, themes, keyboard = true) {
  return themes.flatMap((theme) =>
    platform === 'ios' && keyboard
      ? [{ theme, screenshot: `${theme}-login-keyboard` }, { theme }]
      : [{ theme }],
  );
}

export function verifyLayoutSettings(platform, stage, settings) {
  const { theme, size } = stageSetting(stage);
  assert.equal(settings.theme, theme);
  assert.ok(Math.abs(settings.widthDp - 375) < 1);
  if (platform === 'ios') {
    assert.equal(settings.textSize, size === 'largest' ? largestText : 'large');
    assert.equal(settings.reduceMotion, '1');
  } else {
    assert.equal(settings.textSize, size === 'largest' ? '2.0' : '1.0');
    assert.deepEqual(settings.animations, ['0', '0', '0']);
  }
}

export function pngSize(file) {
  const data = readFileSync(file);
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(data.subarray(12, 16).toString(), 'IHDR');
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

export function layoutDevice(platform, target, command, adb) {
  if (platform === 'ios') {
    const devices = JSON.parse(command('xcrun', ['simctl', 'list', 'devices', 'booted', '--json']));
    const device = Object.values(devices.devices)
      .flat()
      .find((item) => item.udid === target);
    assert.equal(
      device?.deviceTypeIdentifier,
      'com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation',
    );
    const ui = (...args) => command('xcrun', ['simctl', 'ui', target, ...args]);
    const motionSetting = (operation, ...args) =>
      command('xcrun', [
        'simctl',
        'spawn',
        target,
        'defaults',
        operation,
        'com.apple.Accessibility',
        'ReduceMotionEnabled',
        ...args,
      ]);
    const readMotion = () => {
      try {
        return motionSetting('read');
      } catch {
        return null;
      }
    };
    const measure = () => ({
      theme: ui('appearance'),
      textSize: ui('content_size'),
      reduceMotion: readMotion(),
      widthDp: 375,
      pixels: 750,
    });
    const initial = measure();
    return {
      configure(stage) {
        const { theme, size } = stageSetting(stage);
        ui('appearance', theme);
        ui('content_size', size === 'largest' ? largestText : 'large');
        motionSetting('write', '-bool', 'true');
      },
      measure,
      restore() {
        ui('appearance', initial.theme);
        ui('content_size', initial.textSize);
        if (initial.reduceMotion === null) {
          if (readMotion() !== null) motionSetting('delete');
        } else {
          motionSetting('write', '-bool', initial.reduceMotion === '1' ? 'true' : 'false');
        }
      },
    };
  }
  const shell = (...args) => adb('shell', ...args);
  const setting = (namespace, name) => shell('settings', 'get', namespace, name);
  const set = (namespace, name, value) =>
    value === 'null'
      ? shell('settings', 'delete', namespace, name)
      : shell('settings', 'put', namespace, name, value);
  const readDensity = () =>
    Number(
      shell('wm', 'density').match(/(?:Physical|Override) density: (\d+)(?![\s\S]*density:)/)?.[1],
    );
  const readNight = () => shell('cmd', 'uimode', 'night').split(/\s+/).at(-1);
  const measure = () => {
    const pixels = Number(
      shell('wm', 'size').match(/(?:Physical|Override) size: (\d+)x\d+(?![\s\S]*size:)/)?.[1],
    );
    const density = readDensity();
    return {
      theme: readNight() === 'yes' ? 'dark' : 'light',
      textSize: setting('system', 'font_scale'),
      widthDp: (pixels * 160) / density,
      pixels,
      animations: animationKeys.map((name) => setting('global', name)),
    };
  };
  const initial = measure();
  const night = readNight();
  const densityOverride = /Override density: (\d+)/.exec(shell('wm', 'density'))?.[1] ?? 'reset';
  return {
    configure(stage) {
      const { theme, size } = stageSetting(stage);
      shell('wm', 'density', String(Math.round((initial.pixels * 160) / 375)));
      set('system', 'font_scale', size === 'largest' ? '2.0' : '1.0');
      shell('cmd', 'uimode', 'night', theme === 'dark' ? 'yes' : 'no');
      for (const name of animationKeys) set('global', name, '0');
    },
    measure,
    restore() {
      shell('wm', 'density', densityOverride);
      set('system', 'font_scale', initial.textSize);
      shell('cmd', 'uimode', 'night', night);
      for (const [index, name] of animationKeys.entries())
        set('global', name, initial.animations[index]);
    },
  };
}
