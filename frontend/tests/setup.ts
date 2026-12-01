import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => cleanup());

// waitFor / findBy give up after 3 s, not 1: with every file running at once a slow machine passed
// 1 s now and then (a real failure still fails, a little later).
configure({ asyncUtilTimeout: 3000 });

// jsdom does not implement scrolling (ScrollRestoration calls it).
window.scrollTo = () => undefined;
