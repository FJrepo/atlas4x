import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { I18n } from '../core/i18n/i18n';
import type { Credit } from '../core/release/release';
import { adviceText, type AdvisorBrief, type RankAdvice } from './advice';
import { AdvisorPersonas } from './advisor-personas';
import { AdvisorStatements, advisorSources, councilColumns } from './advisor-statements';
import { parseVoiceIndex, voiceKey, VoicePacks, VoicePlayer, type VoiceIndex } from './voice';

const advice = (id: string, place: string, value: string): RankAdvice => ({
  id,
  metric: id,
  place,
  municipalityId: 'test-municipality',
  region: 'Tirol',
  value,
  sources: [],
  rank: 1,
  count: 277,
  phrasing: 0,
});
const briefs: AdvisorBrief[] = [
  { role: 'climate', statements: [advice('climate.sunshine', 'Hall in Tirol', '1.972,9 h')] },
  {
    role: 'tourism',
    statements: [advice('tourism.winter.nights', 'Sölden', '2.110.196 Nächtigungen')],
  },
];
const release = 'at-2026.8+rules-0.3.0.r2';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('voice clip keys', () => {
  it('hash language, advisor and the exact text', async () => {
    const key = await voiceKey('de', 'climate', 'Text');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await voiceKey('de', 'climate', 'Text')).toBe(key);
    expect(await voiceKey('en', 'climate', 'Text')).not.toBe(key);
    expect(await voiceKey('de', 'tourism', 'Text')).not.toBe(key);
    expect(await voiceKey('de', 'climate', 'Text.')).not.toBe(key);
  });

  it('returns no key when an insecure context has no SubtleCrypto', async () => {
    vi.stubGlobal('crypto', {});
    await expect(voiceKey('de', 'climate', 'Text')).resolves.toBeNull();
  });

  it('accept only well-formed clips of the requested release', () => {
    const good = 'a'.repeat(64);
    const index = parseVoiceIndex(
      {
        releaseId: release,
        clips: {
          [good]: { file: `clips/${good}.opus` },
          ['b'.repeat(64)]: { file: '../../secret.opus' },
          short: { file: 'clips/short.opus' },
        },
      },
      release,
    );
    expect([...index.keys()]).toEqual([good]);
    expect(
      parseVoiceIndex(
        { releaseId: 'other', clips: { [good]: { file: `clips/${good}.opus` } } },
        release,
      ).size,
    ).toBe(0);
    expect(parseVoiceIndex('<!doctype html>', release).size).toBe(0);
  });
});

describe('advisor cards with a voice pack', () => {
  function configure(index: VoiceIndex) {
    TestBed.configureTestingModule({
      providers: [
        { provide: VoicePacks, useValue: { index: async () => index } },
        {
          provide: AdvisorPersonas,
          useValue: { load: async () => undefined, personas: signal(new Map()) },
        },
      ],
    });
    TestBed.inject(I18n).setLanguage('de');
  }

  async function render(voiceRelease: string | null = release) {
    const fixture = TestBed.createComponent(AdvisorStatements);
    fixture.componentRef.setInput('briefs', briefs);
    fixture.componentRef.setInput('credits', []);
    fixture.componentRef.setInput('voiceRelease', voiceRelease);
    await fixture.whenStable();
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    return fixture;
  }

  async function renderWithClip() {
    const fixture = await render();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelectorAll('button.voice')).toHaveLength(1);
    });
    return fixture;
  }

  const clip = (key: string | null): [string, string] => [key!, `clips/${key}.opus`];

  it('offers ▶ only for the statement whose exact text has a clip, labelled as AI voice', async () => {
    const shown = adviceText(briefs[0].statements[0], 'de');
    const key = await voiceKey('de', 'climate', shown);
    const stale = await voiceKey('de', 'tourism', adviceText(briefs[1].statements[0], 'de') + ' ');
    configure(new Map([clip(key), clip(stale)]));
    const element: HTMLElement = (await renderWithClip()).nativeElement;
    const buttons = element.querySelectorAll('button.voice');
    // The caption is part of the control and announced as its description.
    const caption = buttons[0].querySelector('.ai');
    expect(buttons[0].textContent).toContain('Vorlesen');
    expect(caption?.textContent?.trim()).toBe('KI-Stimme');
    expect(buttons[0].getAttribute('aria-describedby')).toBe(caption?.id);
    expect(buttons[0].getAttribute('title')).toMatch(/^Vorlesen mit KI-Stimme: /);
    const bubble = buttons[0].closest('li');
    expect(bubble?.textContent).toContain('Hall in Tirol');
    // The clip speaks the full sentence; the bubble shows it without the rank clause, which the chip carries.
    expect(bubble?.getAttribute('data-spoken')).toBe(shown);
    expect(bubble?.querySelector('.chip')?.textContent).toMatch(/Rang \d+ \/ /);
    // Details stay collapsed until asked for.
    const more = bubble?.querySelector<HTMLButtonElement>('button.more');
    const details = bubble?.querySelector<HTMLElement>('.details');
    expect(more?.getAttribute('aria-expanded')).toBe('false');
    expect(details?.hidden).toBe(true);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false');
  });

  it('shows no ▶ without a matching pack or outside the Advisors panel', async () => {
    const key = await voiceKey('en', 'climate', adviceText(briefs[0].statements[0], 'en'));
    configure(new Map([clip(key)]));
    expect((await render()).nativeElement.querySelectorAll('button.voice')).toHaveLength(0);
    TestBed.resetTestingModule();
    const german = await voiceKey('de', 'climate', adviceText(briefs[0].statements[0], 'de'));
    configure(new Map([clip(german)]));
    expect((await render(null)).nativeElement.querySelectorAll('button.voice')).toHaveLength(0);
  });

  it('renders written statements when voice hashing rejects', async () => {
    const digest = vi.fn().mockRejectedValue(new Error('digest failed'));
    vi.stubGlobal('crypto', { subtle: { digest } });
    configure(new Map([clip('a'.repeat(64))]));
    const element: HTMLElement = (await render()).nativeElement;
    expect(digest).toHaveBeenCalledOnce();
    expect(element.querySelector('button.voice')).toBeNull();
    expect(element.textContent).toContain('Hall in Tirol');
  });

  it('keeps dialog audio playing as silent City View cards mount, update and unmount', async () => {
    const key = await voiceKey('de', 'climate', adviceText(briefs[0].statements[0], 'de'));
    configure(new Map([clip(key)]));
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    const dialog = await renderWithClip();
    const button: HTMLButtonElement = dialog.nativeElement.querySelector('button.voice');
    button.click();
    dialog.detectChanges();
    expect(play).toHaveBeenCalledOnce();
    expect(button.getAttribute('aria-pressed')).toBe('true');

    const city = await render(null);
    city.componentRef.setInput('briefs', briefs.slice(1));
    city.detectChanges();
    city.destroy();
    expect(pause).not.toHaveBeenCalled();
    dialog.detectChanges();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    dialog.destroy();
    expect(pause).toHaveBeenCalledOnce();
  });

  it('plays one clip at a time and stops on request', () => {
    const player = TestBed.inject(VoicePlayer);
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    player.toggle('first', 'a', '/voice-packs/a.opus');
    player.toggle('second', 'a', '/voice-packs/a.opus');
    expect(player.isPlaying('first', 'a')).toBe(false);
    expect(player.isPlaying('second', 'a')).toBe(true);
    expect(play).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledTimes(1);
    player.toggle('second', 'a', '/voice-packs/a.opus');
    expect(player.isPlaying('second', 'a')).toBe(false);
  });
});

describe('advisor statement sources', () => {
  it('keeps the main provider and two relevant inputs visible, with shared sources behind a disclosure', () => {
    const sources = [
      'bev-boundaries',
      'eurostat-gdp-nuts3',
      'ghsl',
      'gisco-countries',
      'osm',
      'statat-municipality-register-2026',
      'statat-population-2026',
      'swissboundaries3d',
    ];
    const credits: Credit[] = sources.map((source) => ({
      source,
      name: source,
      licence: 'test',
      attribution: source,
      url: 'https://example.com/' + source,
    }));
    const { primary, method, further } = advisorSources(
      [...sources, 'ghsl', 'unpublished'],
      credits,
    );
    expect(primary?.source).toBe('eurostat-gdp-nuts3');
    expect(method.map(({ source }) => source)).toEqual(['ghsl', 'statat-population-2026']);
    expect(further.map(({ source }) => source)).toEqual([
      'bev-boundaries',
      'osm',
      'statat-municipality-register-2026',
    ]);
  });
});

describe('advisor council columns', () => {
  const cards = (...counts: number[]) =>
    counts.map((n, i) => ({ id: i, statements: Array(n).fill(0) }));
  const ids = (columns: { id: number }[][]) => columns.map((column) => column.map(({ id }) => id));
  const height = (column: { statements: unknown[] }[]) =>
    column.reduce((sum, { statements }) => sum + Math.max(1.75, 0.6 + statements.length) + 0.15, 0);

  it('splits in advisor order and balances estimated heights', () => {
    // The Austria briefing: 1, 2, 2, 2, 1, 1, 2, 2, 3 statements per advisor.
    const [left, right] = councilColumns(cards(1, 2, 2, 2, 1, 1, 2, 2, 3));
    expect([...left, ...right].map(({ id }) => id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Math.abs(height(left) - height(right))).toBeLessThan(2);
    expect(left.length).toBeGreaterThan(0);
    expect(right.length).toBeGreaterThan(0);
  });

  it('keeps a single card in the first column and handles an empty briefing', () => {
    expect(ids(councilColumns(cards(3)))).toEqual([[0], []]);
    expect(ids(councilColumns(cards(1, 1)))).toEqual([[0], [1]]);
    expect(councilColumns([])).toEqual([[], []]);
  });
});
