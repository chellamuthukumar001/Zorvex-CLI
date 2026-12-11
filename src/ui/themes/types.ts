import type { ThemeName } from '../../config/settings.js';

export interface Theme {
  name: ThemeName;
  label: string;
  primary: string;
  secondary: string;
  accent: string;
  text: string;
  muted: string;
  border: string;
  success: string;
  warning: string;
  error: string;
  diffAdd: string;
  diffRemove: string;
  diffMeta: string;
}
