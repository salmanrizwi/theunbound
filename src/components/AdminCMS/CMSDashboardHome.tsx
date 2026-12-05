import React from 'react';
import { User } from '../../types';
import { DashboardNavigationFilter } from '../../services/dashboardMetricsService';
import { OperationsCommandCenter } from './overview/OperationsCommandCenter';

interface CMSDashboardHomeProps {
  onNavigate: (
    section: string,
    subTab?: string,
    recordId?: string,
    filterPreset?: DashboardNavigationFilter
  ) => void;
  currentUser?: User | null;
}

export const CMSDashboardHome: React.FC<CMSDashboardHomeProps> = ({
  onNavigate,
  currentUser = null
}) => {
  return (
    <OperationsCommandCenter
      currentUser={currentUser || null}
      onNavigate={onNavigate}
    />
  );
};
