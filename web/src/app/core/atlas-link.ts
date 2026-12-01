import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { publicMode } from '../public-mode';
import { I18n } from './i18n/i18n';
import type { MapView } from '../map/map-renderer';
import { deepLinkUrl, readDeepLink, writeDeepLink, type DeepLink } from './deep-link';

interface PreviewIndex {
  origin: string;
  editions: Record<string, string>;
  entries: { edition: string; language: string; target: string; value: string; path: string }[];
}

@Injectable()
export class AtlasLink {
  private readonly window = inject(DOCUMENT).defaultView!;
  private readonly destroyRef = inject(DestroyRef);
  private readonly i18n = inject(I18n);
  readonly initial = readDeepLink(this.window.location.href);
  readonly shareStatus = signal<'shareCopied' | 'sharePreviewCopied' | 'shareFailed' | null>(null);
  private readonly previewIndex = signal<PreviewIndex | null>(null);
  readonly previewUrl = computed(() => {
    const index = this.previewIndex();
    const release = this.editionId?.();
    const snapshot = this.snapshot?.();
    if (!index || !release || !snapshot) return null;
    const language = this.i18n.language();
    const target = snapshot.city ? 'city' : snapshot.place ? 'wheel' : 'population';
    if (target === 'population' && (snapshot.explorer || snapshot.region)) return null;
    const value = snapshot.city ?? snapshot.place ?? snapshot.lens;
    const match = index.entries.find(
      (entry) =>
        index.editions[entry.edition] === release &&
        entry.language === language &&
        entry.target === target &&
        entry.value === value,
    );
    return match ? new URL(match.path, index.origin).href : null;
  });
  private viewTimer?: number;
  private shareTimer?: number;
  private snapshot?: () => Omit<DeepLink, 'view'> | undefined;
  private getView?: () => MapView | undefined;
  private editionId?: () => string | undefined;
  private changing = false;
  private restoring = false;
  private restoration = 0;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.window.clearTimeout(this.viewTimer);
      this.window.clearTimeout(this.shareTimer);
      this.restoration++;
    });
  }

  private previewRequest?: Promise<void>;

  preparePreview(): void {
    if (!publicMode) return;
    this.previewRequest ??= this.window
      .fetch('/s/index.json', { priority: 'low' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Share index unavailable');
        const index: PreviewIndex = await response.json();
        if (!this.destroyRef.destroyed) this.previewIndex.set(index);
      })
      .catch(() => {
        this.previewRequest = undefined;
      });
  }

  connect(
    snapshot: () => Omit<DeepLink, 'view'> | undefined,
    getView: () => MapView | undefined,
    editionId: () => string | undefined,
    restore: (link: DeepLink, current: () => boolean) => Promise<void>,
  ): void {
    this.snapshot = snapshot;
    this.getView = getView;
    this.editionId = editionId;
    const onPop = () => {
      this.window.clearTimeout(this.viewTimer);
      const href = this.window.location.href;
      this.i18n.restoreLanguage(href);
      const link = readDeepLink(href);
      void this.restore((current) => restore(link, current));
    };
    this.window.addEventListener('popstate', onPop);
    // The service and its listener are scoped to the app.
    this.destroyRef.onDestroy(() => this.window.removeEventListener('popstate', onPop));
  }

  viewChanged(): void {
    this.window.clearTimeout(this.viewTimer);
    this.viewTimer = this.window.setTimeout(() => this.sync(), 250);
  }

  private currentLink(): DeepLink | undefined {
    const snapshot = this.snapshot?.();
    return snapshot && { ...snapshot, view: this.getView?.() ?? this.initial.view };
  }

  sync(mode: 'replace' | 'push' = 'replace'): void {
    if (this.changing || this.restoring) return;
    const link = this.currentLink();
    if (link) writeDeepLink(this.window, link, mode);
  }

  /** Capture the previous view before a deliberate visit changes a selection or lens. */
  visit(change: () => void): void {
    if (this.restoring) {
      this.restoration++;
      this.restoring = false;
    } else {
      this.sync();
    }
    this.changing = true;
    try {
      change();
    } finally {
      this.changing = false;
    }
    this.sync('push');
  }

  async restore(restore: (current: () => boolean) => Promise<void>): Promise<void> {
    const request = ++this.restoration;
    const current = () => request === this.restoration;
    this.restoring = true;
    try {
      await restore(current);
    } finally {
      if (current()) {
        this.restoring = false;
        this.sync();
      }
    }
  }

  async share(): Promise<void> {
    this.sync();
    const link = this.currentLink();
    const edition = this.editionId?.();
    const { origin, pathname } = this.window.location;
    const base = new URL(origin + pathname);
    base.searchParams.set('lang', this.i18n.language());
    const url = link
      ? deepLinkUrl(base.href, { ...link, releaseId: edition ?? link.releaseId })
      : base;
    await this.copy(url.href, 'shareCopied');
  }

  async sharePreview(): Promise<void> {
    const url = this.previewUrl();
    if (url) await this.copy(url, 'sharePreviewCopied');
  }

  private async copy(
    href: string,
    confirmation: 'shareCopied' | 'sharePreviewCopied',
  ): Promise<void> {
    this.window.clearTimeout(this.shareTimer);
    try {
      await this.window.navigator.clipboard.writeText(href);
      this.shareStatus.set(confirmation);
    } catch {
      this.shareStatus.set('shareFailed');
    }
    this.shareTimer = this.window.setTimeout(() => this.shareStatus.set(null), 2500);
  }

  releaseHref(id: string): string {
    const url = new URL(this.window.location.href);
    url.searchParams.set('release', id);
    return url.href;
  }

  defaultReleaseHref(): string {
    const url = new URL(this.window.location.href);
    const link = this.restoring ? undefined : this.currentLink();
    if (link) return deepLinkUrl(url.href, { ...link, releaseId: null }).href;
    url.searchParams.delete('release');
    return url.href;
  }
}
