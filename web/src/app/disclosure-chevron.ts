import { Component } from '@angular/core';

@Component({
  selector: 'app-disclosure-chevron',
  host: { 'aria-hidden': 'true' },
  template: `
    <svg viewBox="0 0 24 24" fill="none" focusable="false">
      <path
        d="m5 9 7 7 7-7"
        stroke="currentColor"
        stroke-width="2.4"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  `,
  styles: `
    :host {
      display: inline-flex;
      flex: none;
      inline-size: var(--disclosure-chevron-size, 1rem);
      block-size: var(--disclosure-chevron-size, 1rem);
      color: var(--text-muted);
      transition: rotate 140ms ease;
    }

    svg {
      inline-size: 100%;
    }

    @media (prefers-reduced-motion: reduce) {
      :host {
        transition: none;
      }
    }
  `,
})
export class DisclosureChevron {}
