import { Injectable, signal } from '@angular/core';
import { ReleaseError } from '../core/release/release-error';
import { isTransientStatus, retryFetch } from '../core/release/retry-fetch';
import type { Language } from '../core/format';
import type { AdvisorId } from './advice';

/**
 * Key of a spoken clip: SHA-256 (hex) of language, advisor id and the exact final text. A clip can only play for the
 * text it was synthesised from, so a changed number, rank or wording leaves the statement without a ▶ button.
 */
export async function voiceKey(
  language: Language,
  advisor: AdvisorId,
  text: string,
): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const bytes = new TextEncoder().encode(`${language}\n${advisor}\n${text}`);
  const digest = await subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Clip files by key, from a voice pack's `index.json` (see tools/adv/README.md). */
export type VoiceIndex = ReadonlyMap<string, string>;

const KEY = /^[0-9a-f]{64}$/;

/** Accepts only well-formed entries of the pack for this release; anything else yields no clips. */
export function parseVoiceIndex(raw: unknown, releaseId: string): VoiceIndex {
  const clips = new Map<string, string>();
  if (!raw || typeof raw !== 'object') return clips;
  const index = raw as { releaseId?: unknown; clips?: unknown };
  if (index.releaseId !== releaseId || !index.clips || typeof index.clips !== 'object')
    return clips;
  for (const [key, clip] of Object.entries(index.clips as Record<string, { file?: unknown }>)) {
    if (KEY.test(key) && clip?.file === `clips/${key}.opus`) clips.set(key, clip.file);
  }
  return clips;
}

/** Base URL of a release's voice pack (`angular.json` serves `data/voice-packs/` as `/voice-packs/`). */
export function voicePackBase(releaseId: string): string {
  return `/voice-packs/${encodeURIComponent(releaseId)}/`;
}

/** Loads the optional voice index when the Advisors panel opens and shares completed results. */
@Injectable({ providedIn: 'root' })
export class VoicePacks {
  private readonly requests = new Map<string, Promise<VoiceIndex>>();

  index(releaseId: string): Promise<VoiceIndex> {
    let request = this.requests.get(releaseId);
    if (!request) {
      request = retryFetch(() => this.read(releaseId)).catch((error: unknown) => {
        this.requests.delete(releaseId);
        throw error;
      });
      this.requests.set(releaseId, request);
    }
    return request;
  }

  private async read(releaseId: string): Promise<VoiceIndex> {
    try {
      const response = await fetch(voicePackBase(releaseId) + 'index.json');
      // A static host may answer a missing pack with its HTML fallback.
      if (response.status === 404 || response.status === 410) return new Map();
      if (!response.ok)
        throw new ReleaseError(
          'fetch',
          `Voice index (HTTP ${response.status})`,
          isTransientStatus(response.status),
        );
      if (response.headers.get('content-type')?.includes('text/html')) return new Map();
      return parseVoiceIndex(await response.json(), releaseId);
    } catch (error) {
      if (error instanceof SyntaxError) return new Map();
      throw error;
    }
  }
}

/** Plays one clip at a time; never starts on its own. */
@Injectable({ providedIn: 'root' })
export class VoicePlayer {
  readonly failedOwner = signal<string | null>(null);
  private readonly current = signal<{
    owner: string;
    key: string;
    audio: HTMLAudioElement;
  } | null>(null);

  isPlaying(owner: string, key: string): boolean {
    const current = this.current();
    return current?.owner === owner && current.key === key;
  }

  toggle(owner: string, key: string, url: string): void {
    this.failedOwner.set(null);
    const previous = this.current();
    if (previous) this.stop(previous.owner);
    if (previous?.owner === owner && previous.key === key) return;
    const audio = new Audio(url);
    this.current.set({ owner, key, audio });
    const done = () => {
      if (this.current()?.audio === audio) this.stop(owner);
    };
    audio.addEventListener('ended', done);
    const failed = () => {
      if (this.current()?.audio !== audio) return;
      this.stop(owner);
      this.failedOwner.set(owner);
    };
    audio.addEventListener('error', failed);
    audio.play().catch(failed);
  }

  stop(owner: string): void {
    if (this.failedOwner() === owner) this.failedOwner.set(null);
    const current = this.current();
    if (current?.owner !== owner) return;
    const { audio } = current;
    this.current.set(null);
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
}
