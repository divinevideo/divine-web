import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

export function componentPatternMatchesPath(pattern, candidatePath) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`^${escaped.replaceAll('*', '.*').replaceAll('?', '.')}$`);

  return regex.test(candidatePath);
}

export function componentClaimsExit(pattern) {
  return componentPatternMatchesPath(pattern, '/exit') || componentPatternMatchesPath(pattern, '/exit/start');
}

export function componentsClaimPath(components, candidatePath) {
  const { pathname, searchParams } = new URL(candidatePath, 'https://divine.video');
  for (const component of components) {
    const pattern = typeof component === 'string' ? component : component?.['/'];
    if (typeof pattern !== 'string' || !componentPatternMatchesPath(pattern, pathname)) {
      continue;
    }

    const query = component?.['?'];
    if (query && typeof query === 'object' && !Object.entries(query).every(([name, value]) => {
      const items = searchParams.getAll(name);
      return items.length > 0 && items.every(item => componentPatternMatchesPath(value, item));
    })) continue;

    return typeof component === 'object' ? component.exclude !== true : true;
  }

  return false;
}

export const REQUIRED_AASA_PATHS = Object.freeze([
  '/video/*',
  '/l/*',
  '/profile/*',
  '/u/*',
  '/invite/*',
  '/list/*',
  '/people-lists/*',
]);

export function missingRequiredAasaPaths(aasa) {
  const declaredPaths = new Set(
    (aasa?.applinks?.details ?? [])
      .flatMap((detail) => detail.components ?? [])
      .filter((component) => component?.exclude !== true)
      .map((component) => component?.['/'])
      .filter(Boolean),
  );

  return REQUIRED_AASA_PATHS.filter((requiredPath) => !declaredPaths.has(requiredPath));
}

export function declaredComponentsClaimExit(components) {
  return componentsClaimPath(components, '/exit') || componentsClaimPath(components, '/exit/start');
}

const SUPPORTED_USERNAME_AASA_PATHS = Object.freeze([
  '/u/alice',
  '/u/alice/',
  '/u/alice?play=other',
  // Full-length npub for a synthetic all-zero key.
  '/u/npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqzqujme',
]);

const UNSUPPORTED_USERNAME_AASA_PATHS = Object.freeze([
  '/u/',
  '/u//',
  '/u/alice//',
  '/u/alice/play',
  '/u/alice?play=compilation',
  '/u/alice/?sort=recent&play=compilation#2',
  '/u/alice/videos',
  '/u/alice.primal.net',
  '/u/jacky.dvine.video',
  '/u/@alice',
  '/u/alice@primal.net',
  '/u/%40alice',
  '/u/alice%2Eprimal',
  '/u/alice_bob',
]);

export function declaredComponentsClaimSupportedUsernamePaths(components) {
  return SUPPORTED_USERNAME_AASA_PATHS.every(
    (candidatePath) => componentsClaimPath(components, candidatePath),
  );
}

export function declaredComponentsClaimUnsupportedUsernamePaths(components) {
  return UNSUPPORTED_USERNAME_AASA_PATHS.some(
    (candidatePath) => componentsClaimPath(components, candidatePath),
  );
}

async function verifyWellKnown() {
  const requiredFiles = [
    path.join(projectRoot, 'dist', '.well-known', 'apple-app-site-association'),
    path.join(projectRoot, 'dist', '.well-known', 'assetlinks.json'),
  ];

  for (const file of requiredFiles) {
    await access(file);
  }

  const aasa = JSON.parse(
    await readFile(requiredFiles[0], 'utf8'),
  );

  const appIds = aasa?.applinks?.details?.flatMap((detail) => detail.appIDs ?? []);
  if (!Array.isArray(appIds) || appIds.length === 0) {
    throw new Error('apple-app-site-association is missing applinks.details[].appIDs');
  }

  const [missingPath] = missingRequiredAasaPaths(aasa);
  if (missingPath) {
    throw new Error(`apple-app-site-association is missing required path ${missingPath}`);
  }

  const declaredComponentGroups = aasa?.applinks?.details?.map((detail) => detail.components ?? []) ?? [];
  if (declaredComponentGroups.some((components) => declaredComponentsClaimExit(components))) {
    throw new Error('apple-app-site-association must not claim /exit for mobile universal links');
  }
  if (!declaredComponentGroups.some((components) => declaredComponentsClaimSupportedUsernamePaths(components))) {
    throw new Error(
      'apple-app-site-association must claim /u/<username> with or without a trailing slash or non-compilation query, and /u/<npub>',
    );
  }
  if (declaredComponentGroups.some((components) => declaredComponentsClaimUnsupportedUsernamePaths(components))) {
    throw new Error(
      'apple-app-site-association must exclude empty, subpath, compilation, percent-encoded, underscore, and dotted/email NIP-05 /u/* links',
    );
  }

  const assetlinks = JSON.parse(
    await readFile(requiredFiles[1], 'utf8'),
  );

  if (!Array.isArray(assetlinks) || assetlinks.length === 0) {
    throw new Error('assetlinks.json must contain at least one target entry');
  }

  const hasOpenvineTarget = assetlinks.some((entry) => entry?.target?.package_name === 'co.openvine.app');
  if (!hasOpenvineTarget) {
    throw new Error('assetlinks.json does not include co.openvine.app target');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await verifyWellKnown();
}
