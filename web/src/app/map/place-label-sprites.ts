import { CanvasSource, Sprite, Texture } from 'pixi.js';
import type { Language } from '../core/format';
import type { MunicipalityLabel } from '../core/release/places';
import { CHIP_GAP, CHIP_HEIGHT, type ChipIcon, type LabelChip } from './label-banner';
import type { MapTheme } from './map-theme';

/** Fonts, box heights and dot radii per size tier (1 largest), see core/release/label-priority.ts. */
export const TIERS = {
  1: { font: '750 19px system-ui, sans-serif', height: 27, radius: 3.8 },
  2: { font: '700 15px system-ui, sans-serif', height: 23, radius: 3.2 },
  3: { font: '650 13.5px system-ui, sans-serif', height: 21, radius: 2.8 },
  4: { font: '500 12px system-ui, sans-serif', height: 20, radius: 2.5 },
  5: { font: '450 11.5px system-ui, sans-serif', height: 19, radius: 2.3 },
  6: { font: '400 11px system-ui, sans-serif', height: 18, radius: 2.1 },
} as const;
/** Town banners: overview places (region winners and towns of 20,000+) get a plate with a hex badge. */
const SERIF = "Charter, 'Bitstream Charter', 'Noto Serif', Georgia, serif";
const BANNER = {
  1: { font: `750 17px ${SERIF}`, height: 25 },
  2: { font: `700 16px ${SERIF}`, height: 23 },
  other: { font: `600 13px ${SERIF}`, height: 20 },
} as const;
export const BADGE_FONT = '700 10.5px system-ui, sans-serif';
export const CHIP_FONT = '650 10.5px system-ui, sans-serif';

export function chipCaption({ icon, text }: LabelChip, language: Language): string {
  if (icon === 'jobs') return language === 'de' ? text + ' Jobs' : text + ' jobs';
  return text + (language === 'de' ? ' Tertiär' : ' tertiary');
}

export const bannerStyle = (tier: MunicipalityLabel['tier']) =>
  BANNER[tier === 1 || tier === 2 ? tier : 'other'];

interface Size {
  width: number;
  height: number;
}

export interface SpriteLabel {
  name: string;
  tier: MunicipalityLabel['tier'];
  badge: string;
  badgeWidth: number;
  nameWidth: number;
  chips: LabelChip[];
  chipWidths: number[];
  /** Sizes of the text, backplate, banner and banner with chips. */
  sizes: Record<LabelVariant, Size>;
}

export type LabelVariant = 'text' | 'backplate' | 'close' | 'banner' | 'chips';

export function closeLabelTier(tier: MunicipalityLabel['tier']): MunicipalityLabel['tier'] {
  return tier <= 3 ? tier : ((tier - 1) as MunicipalityLabel['tier']);
}

export function textSprite(
  label: SpriteLabel,
  theme: MapTheme,
  resolution: number,
  variant: 'text' | 'backplate' | 'close',
): Sprite {
  const { name } = label;
  const tier = variant === 'close' ? closeLabelTier(label.tier) : label.tier;
  const { width, height } = label.sizes[variant];
  const canvas = document.createElement('canvas');
  const source = new CanvasSource({
    resource: canvas,
    resolution: resolution,
    width,
    height,
  });
  const context = source.context2D;
  context.scale(resolution, resolution);
  if (variant !== 'text') {
    context.globalAlpha = 0.84;
    context.fillStyle = theme.labelHalo;
    context.beginPath();
    context.roundRect(0, 1, width, height - 2, 4);
    context.fill();
    context.globalAlpha = 1;
  }
  context.font = TIERS[tier].font;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  context.lineWidth = tier === 1 ? 3.5 : 3;
  context.strokeStyle = theme.labelHalo;
  context.fillStyle = theme.labelInk;
  context.strokeText(name, width / 2, height / 2);
  context.fillText(name, width / 2, height / 2);
  const sprite = new Sprite({ texture: new Texture({ source }), anchor: 0.5 });
  return sprite;
}

/** A town banner: a plate with the name, a hex badge with the population, and chips below. */
export function bannerSprite(
  label: SpriteLabel,
  chips: boolean,
  theme: MapTheme,
  resolution: number,
  language: Language,
): Sprite {
  const { width, height } = label.sizes[chips ? 'chips' : 'banner'];
  const source = new CanvasSource({
    resource: document.createElement('canvas'),
    resolution: resolution,
    width,
    height,
  });
  const context = source.context2D;
  context.scale(resolution, resolution);
  const style = bannerStyle(label.tier);
  const top = 1;
  const plateHeight = style.height;
  const plateLeft = 1 + label.badgeWidth / 2;
  const plateRight = 1 + label.badgeWidth + label.nameWidth + 15;
  context.fillStyle = theme.bannerPlate;
  context.beginPath();
  context.roundRect(plateLeft, top, plateRight - plateLeft, plateHeight, 4);
  context.fill();
  context.strokeStyle = theme.bannerRule;
  context.globalAlpha = label.tier === 1 ? 1 : 0.7;
  context.lineWidth = label.tier === 1 ? 1.7 : 1;
  context.beginPath();
  context.roundRect(plateLeft + 0.5, top + 0.5, plateRight - plateLeft - 1, plateHeight - 1, 4);
  context.stroke();
  context.globalAlpha = 1;

  // An elongated hex badge with the population, pointed at both ends.
  const badgeTop = top + 0.5;
  const badgeHeight = plateHeight - 1;
  const tip = Math.min(7, badgeHeight / 2);
  const badgeRight = 1 + label.badgeWidth;
  context.beginPath();
  context.moveTo(1, badgeTop + badgeHeight / 2);
  context.lineTo(1 + tip, badgeTop);
  context.lineTo(badgeRight - tip, badgeTop);
  context.lineTo(badgeRight, badgeTop + badgeHeight / 2);
  context.lineTo(badgeRight - tip, badgeTop + badgeHeight);
  context.lineTo(1 + tip, badgeTop + badgeHeight);
  context.closePath();
  context.fillStyle = theme.badgeFill;
  context.fill();
  context.strokeStyle = theme.bannerRule;
  context.stroke();
  context.fillStyle = theme.badgeInk;
  context.font = BADGE_FONT;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const badgeY = badgeTop + badgeHeight / 2;
  context.fillText(label.badge, 5 + label.badgeWidth / 2, badgeY + 0.5);
  context.beginPath();
  context.arc(8, badgeY - 2.4, 1.65, 0, Math.PI * 2);
  context.roundRect(5.2, badgeY, 5.6, 3.7, [2.5, 2.5, 0.7, 0.7]);
  context.fill();

  context.fillStyle = theme.bannerInk;
  context.font = style.font;
  context.textAlign = 'left';
  context.fillText(label.name, badgeRight + 7, top + plateHeight / 2 + 1);

  if (chips) {
    let x = plateLeft + 4;
    const y = top + plateHeight + CHIP_GAP;
    label.chips.forEach((chip, index) => {
      const chipWidth = label.chipWidths[index];
      context.fillStyle = theme.chipFill;
      context.beginPath();
      context.roundRect(x, y, chipWidth, CHIP_HEIGHT, CHIP_HEIGHT / 2);
      context.fill();
      context.strokeStyle = theme.bannerRule;
      context.globalAlpha = 0.6;
      context.stroke();
      context.globalAlpha = 1;
      chipIcon(context, chip.icon, x + 10, y + CHIP_HEIGHT / 2, theme.chipInk);
      context.fillStyle = theme.chipInk;
      context.font = CHIP_FONT;
      context.textAlign = 'left';
      context.fillText(chipCaption(chip, language), x + 18, y + CHIP_HEIGHT / 2 + 0.5);
      x += chipWidth + CHIP_GAP;
    });
  }
  const sprite = new Sprite({ texture: new Texture({ source }), anchor: 0.5 });
  return sprite;
}

/** A dot with a ring, as in `atlas render`; one shared texture per radius. */
export function dotSprite(
  radius: number,
  theme: MapTheme,
  resolution: number,
  dotTextures: Map<number, Texture>,
): Sprite {
  let texture = dotTextures.get(radius);
  if (!texture) {
    const size = Math.ceil(2 * radius + 4);
    const source = new CanvasSource({
      resource: document.createElement('canvas'),
      resolution: Math.max(2, resolution),
      width: size,
      height: size,
    });
    const context = source.context2D;
    context.scale(source.resolution, source.resolution);
    context.beginPath();
    context.arc(size / 2, size / 2, radius, 0, 2 * Math.PI);
    context.lineWidth = 1.4;
    // The ring contrasts with the tile; the dot is the label ink.
    context.strokeStyle = theme.labelHalo;
    context.fillStyle = theme.labelInk;
    context.stroke();
    context.fill();
    texture = new Texture({ source });
    dotTextures.set(radius, texture);
  }
  const dot = new Sprite({ texture, anchor: 0.5 });
  return dot;
}
/** Small procedural chip icons: a briefcase for jobs, a mortarboard for tertiary attainment. */
function chipIcon(
  context: CanvasRenderingContext2D,
  icon: ChipIcon,
  x: number,
  y: number,
  color: string,
): void {
  context.save();
  context.fillStyle = color;
  context.strokeStyle = color;
  context.lineWidth = 1.2;
  if (icon === 'jobs') {
    context.strokeRect(x - 2, y - 4.5, 4, 2);
    context.fillRect(x - 4.5, y - 2.5, 9, 6.5);
  } else {
    context.beginPath();
    context.moveTo(x - 5.5, y - 1.5);
    context.lineTo(x, y - 4.5);
    context.lineTo(x + 5.5, y - 1.5);
    context.lineTo(x, y + 1.5);
    context.closePath();
    context.fill();
    context.fillRect(x - 3, y, 6, 3.2);
    context.beginPath();
    context.moveTo(x + 4.5, y - 1);
    context.lineTo(x + 4.5, y + 3);
    context.stroke();
  }
  context.restore();
}
