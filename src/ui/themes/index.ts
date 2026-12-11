import type { ThemeName } from '../../config/settings.js';
import { terminalTheme } from './terminal.js';
import type { Theme } from './types.js';
import { zorvexDarkTheme } from './zorvexDark.js';
import { zorvexLightTheme } from './zorvexLight.js';

export type { Theme } from './types.js';

export const THEMES: Record<ThemeName, Theme> = {
  'zorvex-dark': zorvexDarkTheme,
  'zorvex-light': zorvexLightTheme,
  terminal: terminalTheme,
};

export function getTheme(name: ThemeName = 'zorvex-dark'): Theme {
  return THEMES[name] ?? zorvexDarkTheme;
}
