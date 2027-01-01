import { extendTheme, type createLocalStorageManager } from '@chakra-ui/react';
import './fonts.css';

const fontFamily = "'Space Grotesk', system-ui, sans-serif";
// A gap in the page's colour keeps the ring visible around any button.
const focusRing =
  '0 0 0 2px var(--chakra-colors-page-bg), 0 0 0 4px var(--chakra-colors-page-ring)';

/** The full page, in the colours of a shared replay: navy, white and yellow. */
export const pageTheme = extendTheme({
  config: { initialColorMode: 'system', useSystemColorMode: true },
  fonts: { heading: fontFamily, body: fontFamily },
  radii: { md: '0.5rem' },
  // Chakra draws every focus-visible ring from this token.
  shadows: { outline: focusRing },
  colors: {
    brand: { yellow: '#FFE373', yellowHover: '#EEC202', onYellow: '#0A1325' },
  },
  semanticTokens: {
    colors: {
      'page.bg': { default: '#F6F8FC', _dark: '#0D2035' },
      // Panels, and the buttons in them.
      'page.surface': { default: '#FFFFFF', _dark: '#132A43' },
      'page.hover': { default: '#E8EDF6', _dark: '#21405F' },
      'page.dialog': { default: '#FFFFFF', _dark: '#16304D' },
      'page.ink': { default: '#0D2035', _dark: '#DBE2FD' },
      'page.muted': { default: '#50607A', _dark: '#9FB0CF' },
      'page.rule': {
        default: 'rgba(13, 32, 53, 0.16)',
        _dark: 'rgba(219, 226, 253, 0.16)',
      },
      // Control outlines, at least 3:1 on a panel.
      'page.control': { default: '#74839B', _dark: '#7F93B5' },
      'page.ring': { default: '#0D2035', _dark: '#EEC202' },
      'page.danger': { default: '#C62A2F', _dark: '#FF9592' },
      'page.glass': {
        default: 'rgba(13, 32, 53, 0.06)',
        _dark: 'rgba(255, 255, 255, 0.12)',
      },
      // What is drawn on top of `page.ink`, or on a switch's track.
      'page.onInk': { default: '#FFFFFF', _dark: '#0D2035' },
    },
  },
  styles: {
    // Chrome gives extension pages a smaller default size than web pages.
    global: {
      body: { bg: 'page.bg', color: 'page.ink', fontSize: '15px' },
      // The player's control bar is white with dark text in either mode.
      '.rr-controller': { colorScheme: 'light', color: '#11103E' },
    },
  },
  components: {
    Link: {
      baseStyle: {
        textDecoration: 'underline',
        textUnderlineOffset: '3px',
        _focusVisible: { boxShadow: focusRing },
      },
    },
    Checkbox: {
      baseStyle: {
        control: {
          borderColor: 'page.control',
          _checked: {
            bg: 'page.ink',
            borderColor: 'page.ink',
            color: 'page.onInk',
            _hover: { bg: 'page.ink', borderColor: 'page.ink' },
          },
          _indeterminate: {
            bg: 'page.ink',
            borderColor: 'page.ink',
            color: 'page.onInk',
          },
        },
      },
    },
    Switch: {
      baseStyle: {
        track: { bg: 'page.control', _checked: { bg: 'page.ink' } },
        thumb: { bg: 'page.onInk' },
      },
    },
    Input: {
      variants: {
        outline: {
          field: {
            borderColor: 'page.control',
            _hover: { borderColor: 'page.ink' },
            _focusVisible: { borderColor: 'page.ink', boxShadow: focusRing },
          },
        },
      },
    },
    Modal: { baseStyle: { dialog: { bg: 'page.dialog', color: 'page.ink' } } },
    Button: {
      baseStyle: { fontWeight: 600 },
      variants: {
        // One per view: the thing to do next.
        primary: {
          bg: 'brand.yellow',
          color: 'brand.onYellow',
          _hover: {
            bg: 'brand.yellowHover',
            _disabled: { bg: 'brand.yellow' },
          },
          _active: { bg: 'brand.yellowHover' },
        },
        secondary: {
          bg: 'page.surface',
          color: 'page.ink',
          border: '1px solid',
          borderColor: 'page.control',
          _hover: { bg: 'page.hover', _disabled: { bg: 'page.surface' } },
          _active: { bg: 'page.hover' },
        },
      },
    },
  },
});

/**
 * The page follows the browser's light or dark setting. Nothing is remembered:
 * Chakra would show a stored mode again after that setting changed.
 */
export const pageColorMode: ReturnType<typeof createLocalStorageManager> = {
  type: 'localStorage',
  get: () => undefined,
  set: () => undefined,
};
