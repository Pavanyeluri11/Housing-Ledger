/** One icon per hazard type, so lists and choices can be scanned by shape as well as by word. */
import type { HazardType } from '../lib/types';
import { EMERGENCY_HAZARDS } from '../lib/types';
import { IconAlert, IconCrack, IconDroplets, IconFlame, IconThermometer, IconWaves, IconZap } from './Icons';

const ICONS: Record<HazardType, (p: { size?: number }) => JSX.Element> = {
  damp_mould: IconDroplets,
  gas_smell: IconFlame,
  electrical_danger: IconZap,
  no_heating_hot_water: IconThermometer,
  water_leak: IconWaves,
  structural_danger: IconCrack,
  other_emergency: IconAlert,
};

export function HazardIcon({ hazard, size = 22, className = 'choice__icon' }: { hazard: HazardType; size?: number; className?: string }) {
  const Icon = ICONS[hazard];
  const emergency = EMERGENCY_HAZARDS.has(hazard);
  return (
    <span className={`${className}${emergency ? ` ${className}--emergency` : ''}`} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}
