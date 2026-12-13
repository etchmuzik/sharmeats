import { selectedSymbols, symbols as baseSymbols } from './symbols';

// Delivered uses a check in text labels and its own parcel illustration in tracking.
const symbols = { ...baseSymbols, delivered: baseSymbols.check };

export type SymbolName = keyof typeof symbols;
export type IconAppearance = 'auto' | 'symbol' | 'artwork';
export type IconProps = {
  name: SymbolName;
  size?: number;
  color?: string;
  active?: boolean;
  appearance?: IconAppearance;
  /** Supply only for a standalone icon. Adjacent text already carries the label. */
  accessibilityLabel?: string;
};

type Source = typeof symbols.home;
export type Artwork = Partial<Record<SymbolName, Source>>;
const selected: Artwork = selectedSymbols;

/** Keep compact controls tintable on any surface, including the selected tab. */
export function iconImageProps(
  { name, size = 18, color, active, appearance = 'auto', accessibilityLabel }: IconProps,
  ink: string,
  artwork: Artwork,
) {
  const photo = appearance === 'artwork' || (appearance === 'auto' && size >= 30)
    ? artwork[name]
    : undefined;
  const symbol = active ? selected[name] ?? symbols[name] : symbols[name];
  return {
    source: photo ?? symbol,
    tintColor: photo ? undefined : color ?? ink,
    resizeMode: 'contain',
    fadeDuration: 0,
    style: { width: size, height: size, flexShrink: 0 },
    'aria-hidden': !accessibilityLabel,
    accessible: Boolean(accessibilityLabel),
    accessibilityElementsHidden: !accessibilityLabel,
    importantForAccessibility: accessibilityLabel ? 'yes' : 'no-hide-descendants',
    accessibilityLabel,
    accessibilityRole: accessibilityLabel ? 'image' : undefined,
  } as const;
}
