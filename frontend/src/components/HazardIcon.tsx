/** One icon per hazard, so lists and choices can be scanned by shape as well as by word. */
import type { HazardCategory, HazardType } from '../lib/types';
import { IconAlert, IconCrack, IconDroplets, IconFlame, IconThermometer, IconWaves, IconZap } from './Icons';

type Icon = (p: { size?: number }) => JSX.Element;

/** Legacy values (old cases). */
const ICONS: Record<HazardType, Icon> = {
  damp_mould: IconDroplets,
  gas_smell: IconFlame,
  electrical_danger: IconZap,
  no_heating_hot_water: IconThermometer,
  water_leak: IconWaves,
  structural_danger: IconCrack,
  other_emergency: IconAlert,
};

/** HL-001 categories. */
const CATEGORY_ICONS: Record<HazardCategory, Icon> = {
  damp_mould: IconDroplets,
  excess_cold: IconThermometer,
  excess_heat: IconThermometer,
  falls: IconAlert,
  structural_collapse: IconCrack,
  fire_explosion: IconFlame,
  electrical: IconZap,
  domestic_hygiene: IconWaves,
  other_hhsrs: IconAlert,
};

export function HazardIcon({
  hazard,
  category,
  emergency = false,
  size = 22,
  className = 'choice__icon',
}: {
  hazard?: HazardType | undefined;
  category?: HazardCategory | undefined;
  emergency?: boolean;
  size?: number;
  className?: string;
}) {
  const Icon = (hazard && ICONS[hazard]) || (category && CATEGORY_ICONS[category]) || IconAlert;
  return (
    <span className={`${className}${emergency ? ` ${className}--emergency` : ''}`} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}
