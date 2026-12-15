// ABOUTME: Shares verified kind-10019 revisions and REST denials across zap sends and history reads
// ABOUTME: Keeps historical routing available to receipt verification while gating live send routing

import type { QueryClient } from '@tanstack/react-query';

import {
  fetchVerifiedNutzapInfo,
  isRegressedNutzapInfo,
  type NutzapInfoRevision,
  type VerifiedNutzapInfoOutcome,
} from '@/lib/zaps/nutzapInfo';

interface SendRoutingFloor {
  highestRevision?: NutzapInfoRevision;
  restDeniedOrWithdrawn: boolean;
  denialEpoch: number;
}

interface RoutingOutcomeResult {
  canSend: boolean;
  /**
   * The lookup answered below what this record already verified: a revision older than the
   * floor, or an empty relay read after a verified revision. Neither is an authoritative change.
   */
  behindFloor: boolean;
}

const MAX_TRACKED_RECIPIENTS = 500;
const floorsByClient = new WeakMap<QueryClient, Map<string, SendRoutingFloor>>();

function getRoutingFloors(queryClient: QueryClient): Map<string, SendRoutingFloor> {
  let floors = floorsByClient.get(queryClient);
  if (!floors) {
    floors = new Map();
    floorsByClient.set(queryClient, floors);
  }
  return floors;
}

function recordRoutingOutcome(
  floors: Map<string, SendRoutingFloor>,
  pubkey: string,
  outcome: VerifiedNutzapInfoOutcome | undefined,
  startedDenialEpoch: number,
): RoutingOutcomeResult {
  if (!outcome) return { canSend: false, behindFloor: false };
  if (outcome.kind === 'empty') {
    return { canSend: false, behindFloor: floors.get(pubkey)?.highestRevision !== undefined };
  }

  const floor = floors.get(pubkey) ?? { denialEpoch: 0, restDeniedOrWithdrawn: false };
  if (outcome.kind === 'not_found') {
    floor.denialEpoch += 1;
    floor.restDeniedOrWithdrawn = true;
  } else {
    if (floor.highestRevision && isRegressedNutzapInfo(outcome.revision, floor.highestRevision)) {
      return { canSend: false, behindFloor: true };
    }
    floor.highestRevision = outcome.revision;
    if (outcome.source === 'rest' && outcome.active && startedDenialEpoch === floor.denialEpoch) {
      floor.restDeniedOrWithdrawn = false;
    }
  }

  floors.delete(pubkey);
  if (floors.size >= MAX_TRACKED_RECIPIENTS) {
    const oldest = floors.keys().next().value;
    if (oldest !== undefined) floors.delete(oldest);
  }
  floors.set(pubkey, floor);
  return {
    canSend: outcome.kind === 'event' && outcome.active && !floor.restDeniedOrWithdrawn,
    behindFloor: false,
  };
}

export async function fetchTrackedNutzapInfo(
  queryClient: QueryClient,
  params: Omit<Parameters<typeof fetchVerifiedNutzapInfo>[0], 'onOutcome'>,
) {
  const floors = getRoutingFloors(queryClient);
  const startedDenialEpoch = floors.get(params.pubkey)?.denialEpoch ?? 0;
  let outcome: VerifiedNutzapInfoOutcome | undefined;
  const info = await fetchVerifiedNutzapInfo({
    ...params,
    onOutcome: (observed) => {
      outcome = observed;
    },
  });
  const { canSend, behindFloor } = recordRoutingOutcome(floors, params.pubkey, outcome, startedDenialEpoch);
  return { info, sendInfo: canSend ? info : null, behindFloor };
}
