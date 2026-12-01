// Small helpers shared by the command-line tools.
import { readBuildInfo } from '../buildInfo.js';

/** The build id, as sent to Jellyfin in the Authorization header (Version="..."). */
export function buildServerVersion(): string {
  // dist/cli/shared.js -> dist/build.json
  return readBuildInfo(new URL('../build.json', import.meta.url)).build;
}
