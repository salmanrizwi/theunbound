import {
  InventoryValidity,
  InventorySurcharge,
  SurchargeOverlapWarning,
  InventoryValidityEvaluation
} from '../types';

export function isValidIsoDateString(dateStr?: string | null): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function resolveInventoryValidity(entity: any): InventoryValidity {
  if (!entity) return { validFrom: '', validTo: '' };
  const validFrom = (
    entity.validity?.validFrom ||
    entity.validityFrom ||
    entity.effectiveFrom ||
    entity.validFrom ||
    ''
  ).trim();
  const validTo = (
    entity.validity?.validTo ||
    entity.validityTo ||
    entity.effectiveTo ||
    entity.validTo ||
    ''
  ).trim();
  return { validFrom, validTo };
}

export function evaluateInventoryValidity(
  entity: any,
  serviceDate?: string,
  serviceEndDate?: string
): InventoryValidityEvaluation {
  if (!entity) {
    return { isValid: false, reason: 'Inventory record not found.' };
  }

  const { validFrom, validTo } = resolveInventoryValidity(entity);

  if (validFrom && !isValidIsoDateString(validFrom)) {
    return { isValid: false, validFrom, validTo, reason: `Malformed Valid From date (${validFrom}).` };
  }
  if (validTo && !isValidIsoDateString(validTo)) {
    return { isValid: false, validFrom, validTo, reason: `Malformed Valid To date (${validTo}).` };
  }
  if (validFrom && validTo && validTo < validFrom) {
    return {
      isValid: false,
      validFrom,
      validTo,
      reason: `Valid To (${validTo}) must be on or after Valid From (${validFrom}).`
    };
  }

  if (serviceDate && serviceDate.trim()) {
    const cleanDate = serviceDate.trim();
    if (!isValidIsoDateString(cleanDate)) {
      return { isValid: false, validFrom, validTo, reason: `Invalid service date (${cleanDate}).` };
    }
    if (validFrom && cleanDate < validFrom) {
      return {
        isValid: false,
        validFrom,
        validTo,
        reason: `Service date (${cleanDate}) is prior to inventory validity start (${validFrom}).`
      };
    }
    if (validTo && cleanDate > validTo) {
      return {
        isValid: false,
        validFrom,
        validTo,
        reason: `Service date (${cleanDate}) is after inventory validity end (${validTo}).`
      };
    }

    if (serviceEndDate && serviceEndDate.trim()) {
      const cleanEnd = serviceEndDate.trim();
      if (isValidIsoDateString(cleanEnd) && validTo && cleanEnd > validTo) {
        return {
          isValid: false,
          validFrom,
          validTo,
          reason: `Service end date (${cleanEnd}) exceeds inventory validity end (${validTo}).`
        };
      }
    }
  }

  return {
    isValid: true,
    validFrom: validFrom || undefined,
    validTo: validTo || undefined
  };
}

export function detectSurchargeOverlaps(surcharges?: InventorySurcharge[]): SurchargeOverlapWarning[] {
  if (!surcharges || !Array.isArray(surcharges) || surcharges.length < 2) return [];
  const activeValid = surcharges.filter(
    s =>
      s &&
      s.status === 'ACTIVE' &&
      isValidIsoDateString(s.validFrom) &&
      isValidIsoDateString(s.validTo) &&
      s.validTo >= s.validFrom
  );

  const warnings: SurchargeOverlapWarning[] = [];
  for (let i = 0; i < activeValid.length; i++) {
    for (let j = i + 1; j < activeValid.length; j++) {
      const a = activeValid[i];
      const b = activeValid[j];
      if (a.validFrom <= b.validTo && b.validFrom <= a.validTo) {
        const overlapStart = a.validFrom > b.validFrom ? a.validFrom : b.validFrom;
        const overlapEnd = a.validTo < b.validTo ? a.validTo : b.validTo;
        warnings.push({
          firstId: a.surchargeId,
          firstName: a.name || 'Surcharge',
          secondId: b.surchargeId,
          secondName: b.name || 'Surcharge',
          overlapStart,
          overlapEnd,
          message: `"${a.name || 'Unnamed'}" (${a.validFrom} – ${a.validTo}) overlaps with "${b.name || 'Unnamed'}" (${b.validFrom} – ${b.validTo}).`
        });
      }
    }
  }
  return warnings;
}
