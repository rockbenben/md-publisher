import { theme as antdTheme, type ThemeConfig } from 'antd';
import type { ThemeMode } from './api/types';

export type ResolvedTheme = 'light' | 'dark';

/** Unknown/missing values (old settings.json) fall back to following the system. */
export function resolveThemeMode(value: unknown): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

// --- Palettes mirrored from web/src/styles/global.css.
// Single dominant neutral (warm paper + ink) with one sharp accent (cinnabar).
// The dark set is the same letterpress idea on warm graphite, not a cold grey;
// its text/accent pairs are picked to stay on the AA side of the contrast floor.
//
// Three accent roles, kept apart because one colour cannot serve all three:
//   cinnabar      fills, borders, the checkmark / active underline   (non-text)
//   cinnabarText  text and icons drawn in the accent colour           (AA on paper)
//   accentInk     text on top of a cinnabar fill                      (AA on cinnabar)
// In light mode cinnabar itself is dark enough for text; in
// dark mode the fill colour is too dark against graphite (3.8:1), so text uses
// the lighter cinnabar-deep instead and the fill ink is plain white.
const LIGHT = {
  paper: '#f7f6f2',
  paperRaised: '#fffefa',
  paperSunken: '#f2f0ea',
  ink: '#1c1a17',
  inkSoft: '#5c564c',
  inkFaint: '#6a6354',
  rule: '#e2ded5',
  /** Interactive boundaries (inputs, buttons, checkboxes): >= 3:1 on paper/raised. */
  control: '#857b6a',
  cinnabar: '#c23b2e',
  cinnabarDeep: '#9e2d22',
  cinnabarText: '#c23b2e',
  /** Hover/active fill behind white text: darker than cinnabar so text stays >= 4.5:1. */
  cinnabarFillHover: '#9e2d22',
  cinnabarFillActive: '#83251c',
  accentInk: '#f7f6f2',
  sealWash: 'rgba(194, 59, 46, 0.08)',
  airmail: '#2e5077',
  verdigris: '#36703f',
  tooltipBg: '#1c1a17',
} as const;

const DARK = {
  paper: '#1a1714',
  paperRaised: '#24201b',
  paperSunken: '#12100e',
  ink: '#ece5d8',
  inkSoft: '#bdb4a4',
  inkFaint: '#9c9383',
  rule: '#3b352d',
  control: '#857c6b',
  cinnabar: '#c8493b',
  cinnabarDeep: '#e07a6a',
  cinnabarText: '#e07a6a',
  cinnabarFillHover: '#b43d31',
  cinnabarFillActive: '#9e3329',
  accentInk: '#ffffff',
  sealWash: 'rgba(200, 73, 59, 0.16)',
  airmail: '#8fb4e0',
  verdigris: '#7fc08a',
  tooltipBg: '#0f0e0c',
} as const;

// antd v6 ships CSS variables on by default. We keep components as the
// accessible interaction base and push the *look* through seed tokens +
// per-component overrides so nothing reads as "stock antd". Fonts come from the
// single source in global.css via the --font-ui CSS variable.
export function themeFor(resolved: ResolvedTheme): ThemeConfig {
  const dark = resolved === 'dark';
  const C = dark ? DARK : LIGHT;
  return {
    algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: C.cinnabar,
      // antd's derived hover/active tints (lighter than the base) put white
      // button text at ~3.5–4.0:1. Use explicit darker fills instead.
      colorPrimaryHover: C.cinnabarFillHover,
      colorPrimaryActive: C.cinnabarFillActive,
      colorInfo: C.airmail,
      colorSuccess: C.verdigris,
      colorError: C.cinnabarDeep,
      colorBgBase: C.paper,
      colorTextBase: C.ink,
      // colorBorder draws control outlines (buttons, inputs, checkboxes) and
      // must stay visible at 3:1; hairline dividers use colorBorderSecondary.
      colorBorder: C.control,
      colorBorderSecondary: C.rule,
      // antd builds its keyboard focus outline from colorPrimaryBorder. The
      // derived tint (a pale pink) was nearly invisible on paper; point it at
      // the accent text colour so every control's focus ring is legible.
      colorPrimaryBorder: C.cinnabarText,
      colorTextSecondary: C.inkSoft,
      colorTextTertiary: C.inkFaint,
      colorTextPlaceholder: C.inkFaint,
      borderRadius: 7,
      borderRadiusLG: 10,
      borderRadiusSM: 5,
      borderRadiusXS: 1,
      fontFamily: 'var(--font-ui)',
      fontSize: 14,
      controlHeight: 36,
      wireframe: false,
      boxShadow: dark ? '0 1px 0 rgba(0,0,0,0.35)' : '0 1px 0 rgba(28,26,23,0.04)',
      boxShadowSecondary: dark
        ? '0 10px 30px -12px rgba(0,0,0,0.65)'
        : '0 8px 28px -12px rgba(28,26,23,0.28)',
    },
    components: {
      Button: {
        fontWeight: 600,
        primaryShadow: 'none',
        defaultShadow: 'none',
        controlHeight: 36,
        controlHeightLG: 46,
        colorBgContainer: C.paperRaised,
      },
      Checkbox: {
        borderRadiusSM: 5,
        colorPrimary: C.cinnabar,
      },
      Input: {
        colorBgContainer: C.paperRaised,
        hoverBorderColor: C.cinnabarText,
        activeBorderColor: C.cinnabarText,
        activeShadow: dark ? '0 0 0 2px rgba(224,122,106,0.24)' : '0 0 0 2px rgba(194,59,46,0.12)',
        paddingBlock: 7,
      },
      Modal: {
        contentBg: C.paperRaised,
        headerBg: C.paperRaised,
        titleColor: C.ink,
        borderRadiusLG: 10,
      },
      // The stock segmented (light grey track + near-white thumb) is almost
      // indistinguishable on warm paper — both the selected segment and the
      // focus outline slipped under 1.3:1. Give the track paper, the selected
      // segment seal wash + deep accent text (5.4:1 on the washed track), and
      // a cinnabar inset ring (global.css).
      Segmented: {
        trackBg: C.paperSunken,
        itemColor: C.inkSoft,
        itemHoverColor: C.ink,
        itemSelectedBg: C.sealWash,
        itemSelectedColor: C.cinnabarDeep,
      },
      Switch: {
        colorPrimary: C.cinnabar,
        colorPrimaryHover: C.cinnabarFillHover,
      },
      Tooltip: {
        colorBgSpotlight: C.tooltipBg,
        borderRadius: 7,
      },
      Message: {
        // Raised paper + the algorithm's ink so the toast stays legible in
        // both themes (a hardcoded light bg left dark-theme text unreadable).
        contentBg: C.paperRaised,
        borderRadiusLG: 10,
      },
      Tag: {
        defaultBg: C.sealWash,
        defaultColor: C.cinnabarDeep,
        borderRadiusSM: 5,
      },
      Empty: {
        colorTextDescription: C.inkFaint,
      },
    },
  };
}
