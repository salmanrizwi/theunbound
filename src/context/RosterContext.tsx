import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import { 
  RosterResource, 
  ProductRosterRule, 
  ProductRosterDateOverride, 
  AvailabilityCheckResult, 
  DateAvailabilityStatus 
} from '../types';
import { envService } from '../services/environment';
import { AppDatabase } from '../services/db';

interface RosterContextType {
  resources: RosterResource[];
  rosterRules: Record<string, ProductRosterRule>;
  checkDateAvailability: (productId: string, dateStr: string, requestedPax?: number) => AvailabilityCheckResult;
  toggleBlackoutDate: (productId: string, dateStr: string, reason?: string) => void;
  setDateOverride: (productId: string, override: ProductRosterDateOverride) => void;
  removeDateOverride: (productId: string, dateStr: string) => void;
  assignResource: (productId: string, dateStr: string, resourceId: string) => void;
  setOperatingDays: (productId: string, days: string[]) => void;
  addResource: (resource: Omit<RosterResource, 'id'>) => void;
  updateResource: (id: string, resource: Partial<RosterResource>) => void;
  deleteResource: (id: string) => void;
  getNextAvailableDate: (productId: string, startDateStr?: string) => string | null;
  getMonthlyAvailabilityMap: (productId: string, year: number, month: number) => Record<string, AvailabilityCheckResult>;
  resetRosterToDefaults: () => void;
}

const RosterContext = createContext<RosterContextType | undefined>(undefined);

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const RosterProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const allowDemo = envService.allowDemoData();
  const db = AppDatabase.getInstance();

  const [resources, setResources] = useState<RosterResource[]>(() => db.getResources());

  useEffect(() => {
    // Scoped subscription: only update when roster_resources changes
    const unsubscribe = db.subscribeToCollections(['roster_resources'], () => {
      setResources(db.getResources());
    });
    return unsubscribe;
  }, [db]);

  const [rosterRules, setRosterRules] = useState<Record<string, ProductRosterRule>>(() => {
    try {
      if (typeof window !== 'undefined') {
        const saved = localStorage.getItem('unbound_roster_rules');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed && typeof parsed === 'object') return parsed;
        }
      }
    } catch {}
    return {};
  });

  const hasRulesMutatedRef = React.useRef(false);

  useEffect(() => {
    if (!allowDemo || Object.keys(rosterRules).length > 0) return;
    void import('../data/initialRoster').then(m => {
      hasRulesMutatedRef.current = true;
      setRosterRules(prev => (Object.keys(prev).length === 0 ? m.INITIAL_PRODUCT_ROSTER_RULES : prev));
    });
  }, [allowDemo]);

  useEffect(() => {
    if (!hasRulesMutatedRef.current && Object.keys(rosterRules).length === 0) return;
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem('unbound_roster_rules', JSON.stringify(rosterRules));
      }
    } catch {}
  }, [rosterRules]);

  // Helper to parse date string YYYY-MM-DD reliably without timezone shift
  const parseDate = (dateStr: string) => {
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      return new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
    }
    return new Date(dateStr);
  };

  const getDayName = (dateStr: string) => {
    const d = parseDate(dateStr);
    return DAY_NAMES[d.getDay()];
  };

  const getRuleForProduct = React.useCallback((productId: string): ProductRosterRule => {
    const existing = rosterRules[productId];
    if (existing) {
      return {
        ...existing,
        operatingDays: existing.operatingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        blackoutDates: existing.blackoutDates || [],
        dateOverrides: existing.dateOverrides || {}
      };
    }
    // Default fallback rule if product doesn't have custom roster rule yet
    return {
      productId,
      operatingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      defaultCapacity: 12,
      blackoutDates: [],
      dateOverrides: {}
    };
  }, [rosterRules]);

  const checkDateAvailability = (
    productId: string, 
    dateStr: string, 
    requestedPax: number = 1
  ): AvailabilityCheckResult => {
    if (!dateStr) {
      return {
        isAvailable: false,
        status: 'OFF_ROSTER',
        date: dateStr,
        reason: 'Please select a valid travel date',
        operatingDayName: '',
        maxCapacity: 0,
        remainingCapacity: 0
      };
    }

    const rule = getRuleForProduct(productId);
    const dayName = getDayName(dateStr);

    // 1. Check if date is in explicit blackout list
    if (rule.blackoutDates.includes(dateStr)) {
      const override = rule.dateOverrides[dateStr];
      const reason = override?.reason || 'Scheduled operational blackout / DMC seasonal maintenance';
      return {
        isAvailable: false,
        status: 'BLOCKED',
        date: dateStr,
        reason,
        operatingDayName: dayName,
        maxCapacity: 0,
        remainingCapacity: 0,
        assignedResourceName: override?.assignedResourceName,
        nextAvailableDate: getNextAvailableDate(productId, dateStr) || undefined
      };
    }

    // 2. Check if specific date has an override status
    const override = rule.dateOverrides[dateStr];
    if (override) {
      if (override.status === 'BLOCKED' || override.status === 'OFF_ROSTER' || override.status === 'MAINTENANCE') {
        return {
          isAvailable: false,
          status: override.status,
          date: dateStr,
          reason: override.reason || `Date is ${(override.status || '').toLowerCase().replace('_', ' ')} in DMC roster`,
          operatingDayName: dayName,
          maxCapacity: override.maxCapacity || 0,
          remainingCapacity: 0,
          assignedResourceName: override.assignedResourceName,
          nextAvailableDate: getNextAvailableDate(productId, dateStr) || undefined
        };
      }

      if (override.status === 'SOLD_OUT') {
        return {
          isAvailable: false,
          status: 'SOLD_OUT',
          date: dateStr,
          reason: override.reason || 'All allocated slots are fully booked for this date',
          operatingDayName: dayName,
          maxCapacity: override.maxCapacity || rule.defaultCapacity,
          remainingCapacity: 0,
          assignedResourceName: override.assignedResourceName,
          nextAvailableDate: getNextAvailableDate(productId, dateStr) || undefined
        };
      }

      const maxCap = override.maxCapacity !== undefined ? override.maxCapacity : rule.defaultCapacity;
      const booked = override.bookedPax || 0;
      const remaining = Math.max(0, maxCap - booked);

      if (requestedPax > remaining) {
        return {
          isAvailable: false,
          status: 'SOLD_OUT',
          date: dateStr,
          reason: `Only ${remaining} spaces left on this date (Requested: ${requestedPax} pax)`,
          operatingDayName: dayName,
          maxCapacity: maxCap,
          remainingCapacity: remaining,
          assignedResourceName: override.assignedResourceName,
          nextAvailableDate: getNextAvailableDate(productId, dateStr) || undefined
        };
      }

      return {
        isAvailable: true,
        status: remaining <= 2 ? 'LIMITED' : 'AVAILABLE',
        date: dateStr,
        reason: remaining <= 2 ? `Limited availability: only ${remaining} slots remaining` : 'Confirmed roster availability',
        operatingDayName: dayName,
        maxCapacity: maxCap,
        remainingCapacity: remaining,
        assignedResourceName: override.assignedResourceName
      };
    }

    // 3. Check regular weekly operating days
    const opDays = rule.operatingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    if (!opDays.includes(dayName)) {
      return {
        isAvailable: false,
        status: 'OFF_ROSTER',
        date: dateStr,
        reason: `Does not operate on ${dayName}s (Operating days: ${opDays.join(', ')})`,
        operatingDayName: dayName,
        maxCapacity: 0,
        remainingCapacity: 0,
        nextAvailableDate: getNextAvailableDate(productId, dateStr) || undefined
      };
    }

    // Lookup default assigned resource if available
    let assignedResourceName: string | undefined = undefined;
    if (rule.assignedDefaultResourceId) {
      const resObj = resources.find(r => r.id === rule.assignedDefaultResourceId);
      if (resObj) {
        assignedResourceName = `${resObj.name} (${resObj.role})`;
      }
    }

    // Available
    return {
      isAvailable: true,
      status: 'AVAILABLE',
      date: dateStr,
      reason: 'Guaranteed operational slot available in DMC Roster',
      operatingDayName: dayName,
      maxCapacity: rule.defaultCapacity,
      remainingCapacity: rule.defaultCapacity,
      assignedResourceName
    };
  };

  const getNextAvailableDate = (productId: string, startDateStr?: string): string | null => {
    const baseDate = startDateStr ? parseDate(startDateStr) : new Date();
    
    // Check up to 60 days ahead
    for (let i = 1; i <= 60; i++) {
      const testDate = new Date(baseDate);
      testDate.setDate(baseDate.getDate() + i);
      
      const year = testDate.getFullYear();
      const month = String(testDate.getMonth() + 1).padStart(2, '0');
      const day = String(testDate.getDate()).padStart(2, '0');
      const dateStr = `${year}-${month}-${day}`;
      
      const check = checkDateAvailability(productId, dateStr, 1);
      if (check.isAvailable) {
        return dateStr;
      }
    }
    return null;
  };

  const getMonthlyAvailabilityMap = (
    productId: string, 
    year: number, 
    month: number
  ): Record<string, AvailabilityCheckResult> => {
    const map: Record<string, AvailabilityCheckResult> = {};
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    
    for (let d = 1; d <= daysInMonth; d++) {
      const monthStr = String(month + 1).padStart(2, '0');
      const dayStr = String(d).padStart(2, '0');
      const dateStr = `${year}-${monthStr}-${dayStr}`;
      
      map[dateStr] = checkDateAvailability(productId, dateStr, 1);
    }
    return map;
  };

  const toggleBlackoutDate = React.useCallback((productId: string, dateStr: string, reason?: string) => {
    hasRulesMutatedRef.current = true;
    setRosterRules(prev => {
      const rule = prev[productId] || {
        productId,
        operatingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        defaultCapacity: 12,
        blackoutDates: [],
        dateOverrides: {}
      };

      const isCurrentlyBlackout = rule.blackoutDates.includes(dateStr);
      let newBlackoutDates: string[];
      const newOverrides = { ...rule.dateOverrides };

      if (isCurrentlyBlackout) {
        newBlackoutDates = rule.blackoutDates.filter(d => d !== dateStr);
        delete newOverrides[dateStr];
      } else {
        newBlackoutDates = [...rule.blackoutDates, dateStr];
        newOverrides[dateStr] = {
          date: dateStr,
          status: 'BLOCKED',
          reason: reason || 'Operational DMC Blackout / Resource Blocked'
        };
      }

      return {
        ...prev,
        [productId]: {
          ...rule,
          blackoutDates: newBlackoutDates,
          dateOverrides: newOverrides
        }
      };
    });
  }, []);

  const setDateOverride = React.useCallback((productId: string, override: ProductRosterDateOverride) => {
    hasRulesMutatedRef.current = true;
    setRosterRules(prev => {
      const rule = prev[productId] || {
        productId,
        operatingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        defaultCapacity: 12,
        blackoutDates: [],
        dateOverrides: {}
      };

      let newBlackoutDates = [...rule.blackoutDates];
      if (override.status === 'BLOCKED' || override.status === 'OFF_ROSTER' || override.status === 'MAINTENANCE') {
        if (!newBlackoutDates.includes(override.date)) {
          newBlackoutDates.push(override.date);
        }
      } else {
        newBlackoutDates = newBlackoutDates.filter(d => d !== override.date);
      }

      return {
        ...prev,
        [productId]: {
          ...rule,
          blackoutDates: newBlackoutDates,
          dateOverrides: {
            ...rule.dateOverrides,
            [override.date]: override
          }
        }
      };
    });
  }, []);

  const removeDateOverride = React.useCallback((productId: string, dateStr: string) => {
    hasRulesMutatedRef.current = true;
    setRosterRules(prev => {
      const rule = prev[productId];
      if (!rule) return prev;

      const newOverrides = { ...rule.dateOverrides };
      delete newOverrides[dateStr];

      return {
        ...prev,
        [productId]: {
          ...rule,
          blackoutDates: rule.blackoutDates.filter(d => d !== dateStr),
          dateOverrides: newOverrides
        }
      };
    });
  }, []);

  const assignResource = React.useCallback((productId: string, dateStr: string, resourceId: string) => {
    const resource = resources.find(r => r.id === resourceId);
    if (!resource) return;

    setDateOverride(productId, {
      date: dateStr,
      status: 'AVAILABLE',
      assignedResourceId: resource.id,
      assignedResourceName: `${resource.name} (${resource.role})`,
      notes: `Assigned DMC ${(resource.role || '').toLowerCase()}`
    });
  }, [resources, setDateOverride]);

  const setOperatingDays = React.useCallback((productId: string, days: string[]) => {
    hasRulesMutatedRef.current = true;
    setRosterRules(prev => {
      const rule = prev[productId] || {
        productId,
        operatingDays: days,
        defaultCapacity: 12,
        blackoutDates: [],
        dateOverrides: {}
      };

      return {
        ...prev,
        [productId]: {
          ...rule,
          operatingDays: days
        }
      };
    });
  }, []);

  const addResource = React.useCallback((resourceData: Omit<RosterResource, 'id'>) => {
    const newRes: RosterResource = {
      ...resourceData,
      id: `res-${Date.now()}`
    };
    db.saveResource(newRes, null);
    setResources(db.getResources());
  }, [db]);

  const updateResource = React.useCallback((id: string, resourceData: Partial<RosterResource>) => {
    const current = db.getResourceById(id);
    if (current) {
      const updated: RosterResource = { ...current, ...resourceData };
      db.saveResource(updated, null);
      setResources(db.getResources());
    }
  }, [db]);

  const deleteResource = React.useCallback((id: string) => {
    db.deleteResource(id, null);
    setResources(db.getResources());
  }, [db]);

  const resetRosterToDefaults = React.useCallback(() => {
    if (allowDemo) {
      void import('../data/initialRoster').then(m => {
        m.INITIAL_ROSTER_RESOURCES.forEach(r => db.saveResource(r, null));
        setResources(db.getResources());
        setRosterRules(m.INITIAL_PRODUCT_ROSTER_RULES);
      });
    } else {
      setResources([]);
      setRosterRules({});
    }
    try {
      if (typeof window !== 'undefined') {
        localStorage.removeItem('unbound_roster_rules');
      }
    } catch {}
  }, [allowDemo, db]);

  const contextValue = useMemo<RosterContextType>(() => ({
    resources,
    rosterRules,
    checkDateAvailability,
    toggleBlackoutDate,
    setDateOverride,
    removeDateOverride,
    assignResource,
    setOperatingDays,
    addResource,
    updateResource,
    deleteResource,
    getNextAvailableDate,
    getMonthlyAvailabilityMap,
    resetRosterToDefaults
  }), [
    resources,
    rosterRules,
    toggleBlackoutDate,
    setDateOverride,
    removeDateOverride,
    assignResource,
    setOperatingDays,
    addResource,
    updateResource,
    deleteResource,
    resetRosterToDefaults
  ]);

  return (
    <RosterContext.Provider value={contextValue}>
      {children}
    </RosterContext.Provider>
  );
};

export const useRoster = () => {
  const context = useContext(RosterContext);
  if (!context) {
    throw new Error('useRoster must be used within a RosterProvider');
  }
  return context;
};
