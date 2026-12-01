import { DOCUMENT } from '@angular/common';
import {
  Component,
  afterRenderEffect,
  inject,
  output,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { AtlasSourceStatus } from './atlas-source-status';
import { AtlasLink } from './core/atlas-link';
import { I18n, type Message } from './core/i18n/i18n';
import { ReleaseState } from './core/release/release-state';
import { AtlasStartup } from './map/atlas-startup';

export type AtlasDialogRequest =
  | { kind: 'help'; trigger?: HTMLElement }
  | { kind: 'sources'; trigger: HTMLElement; source?: string };

@Component({
  selector: 'app-atlas-dialogs',
  imports: [AtlasSourceStatus],
  templateUrl: './atlas-dialogs.html',
  host: { style: 'display: contents' },
})
export class AtlasDialogs {
  protected readonly i18n = inject(I18n);
  protected readonly link = inject(AtlasLink);
  protected readonly state = inject(ReleaseState);
  protected readonly startup = inject(AtlasStartup);
  protected readonly siteLicences = !!inject(DOCUMENT).querySelector(
    'meta[name="atlas-edition-summary"]',
  );
  private popoverTrigger?: HTMLElement;
  private readonly sourceTarget = signal<string | undefined>(undefined);
  private readonly sources = viewChild.required<ElementRef<HTMLDialogElement>>('sources');
  private readonly help = viewChild.required<ElementRef<HTMLDialogElement>>('help');
  protected readonly shortcutRows: readonly { keys: string; text: Message }[] = [
    { keys: '/', text: 'helpSearch' },
    { keys: '← →', text: 'helpEastWest' },
    { keys: 'Q E', text: 'helpNorth' },
    { keys: 'Z C', text: 'helpSouth' },
    { keys: 'Enter', text: 'helpEnter' },
    { keys: 'Esc', text: 'helpEscape' },
    { keys: '?', text: 'helpOpen' },
  ];

  constructor() {
    afterRenderEffect(() => {
      const source = this.sourceTarget();
      if (!source || this.startup.creditsStatus()) return;
      const dialog = this.sources().nativeElement;
      if (dialog.open) dialog.ownerDocument.getElementById(`source-${source}`)?.focus();
      this.sourceTarget.set(undefined);
    });
  }

  open(request: AtlasDialogRequest): void {
    this.popoverTrigger = request.trigger;
    if (request.kind === 'help') {
      this.help().nativeElement.showModal();
      return;
    }
    this.state.loadEditions();
    const dialog = this.sources().nativeElement;
    dialog.showModal();
    this.sourceTarget.set(request.source);
    if (this.startup.creditsStatus() === 'failed') void this.startup.retrySources()?.();
  }

  closeOpenDialogs(): void {
    this.sources().nativeElement.close();
    this.help().nativeElement.close();
  }

  readonly replay = output<HTMLElement | undefined>();

  protected startTour(): void {
    const trigger = this.popoverTrigger;
    this.closeHelp();
    this.replay.emit(trigger);
  }

  protected closeHelp(): void {
    this.help().nativeElement.close();
  }

  protected onHelpClose(): void {
    this.restoreTriggerFocus(this.help().nativeElement);
  }

  protected closeSources(): void {
    this.sources().nativeElement.close();
  }

  protected databaseDownload(releaseId: string): string {
    // Cloudflare Pages matches _redirects against the literal path, so keep '+' unencoded.
    return `/releases/${encodeURIComponent(releaseId).replaceAll('%2B', '+')}.zip`;
  }

  protected onSourcesClose(): void {
    this.sourceTarget.set(undefined);
    this.restoreTriggerFocus(this.sources().nativeElement);
  }

  private restoreTriggerFocus(dialog: HTMLDialogElement): void {
    const active = dialog.ownerDocument.activeElement;
    if (active === dialog.ownerDocument.body || dialog.contains(active)) {
      this.popoverTrigger?.focus({ preventScroll: true });
    }
    this.popoverTrigger = undefined;
  }
}
