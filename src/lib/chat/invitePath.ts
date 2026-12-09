/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
 * If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { matchRoutes } from 'react-router-dom';

export function classifyInvitePath(pathname: string): { code?: string; real: boolean } {
  const code = matchRoutes([{ path: '/invite/:code' }], { pathname })?.[0]?.params.code;
  return { code, real: code?.startsWith('naddr1') ?? false };
}
