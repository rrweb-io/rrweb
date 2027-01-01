// @vitest-environment happy-dom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChakraProvider } from '@chakra-ui/react';
import { afterEach, expect, it, vi } from 'vitest';

/** The header's links in the build for one browser. */
async function linksIn(browser: 'chrome' | 'firefox') {
  vi.stubEnv('VITE_TARGET_BROWSER', browser);
  vi.resetModules();
  const { Header } = await import('./Header');
  const page = document.createElement('div');
  page.innerHTML = renderToStaticMarkup(
    createElement(ChakraProvider, null, createElement(Header)),
  );
  expect(page.querySelector('[aria-label="rrweb"]')).toBeTruthy();
  return Array.from(page.querySelectorAll('a'), (a) => [a.textContent, a.href]);
}

afterEach(() => void vi.unstubAllEnvs());

it('links to the dashboard, except in Firefox, which has no Cloud', async () => {
  const { config } = await import('~/config');
  const dashboard = new URL(config.dashboardUrl).href;
  expect(await linksIn('chrome')).toEqual([['Dashboard', dashboard]]);
  expect(await linksIn('firefox')).toEqual([]);
});
