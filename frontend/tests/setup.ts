import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => cleanup());

// jsdom does not implement scrolling (ScrollRestoration calls it).
window.scrollTo = () => undefined;
