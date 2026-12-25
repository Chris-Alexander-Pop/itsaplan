'use client';

import { Globe, LayoutDashboard, ScrollText, WalletCards, Wrench } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { WorkspaceSummary } from '@/lib/api/endpoints/workspaces';
import type { WorkspaceSection } from '@/features/teams/types/workspaceSection';
import WorkspaceAgentBudgetsPage from '@/features/agent-budgets/WorkspaceAgentBudgetsPage';
import WorkspaceAuditLogPage from '@/features/audit-log/WorkspaceAuditLogPage';
import WorkspaceDashboardPage from '@/features/dashboards/WorkspaceDashboardPage';
import PortalPage from '@/features/forms/PortalPage';
import HttpToolsPanel from '@/features/http-tools/HttpToolsPanel';

// Lists the core workspace sections together with Flightdeck's unlocked dashboard,
// agent-budgets, http-tools, audit-log, and portal pages.
export default function useWorkspaceSections(
  workspace: WorkspaceSummary,
  core: WorkspaceSection[],
): WorkspaceSection[] {
  const t = useTranslations('sections.previews');
  const afterUsage = core.findIndex((section) => section.id === 'agent-usage') + 1;
  const sections: WorkspaceSection[] = [
    {
      id: 'dashboard',
      label: t('dashboard.title'),
      icon: LayoutDashboard,
      group: 'overview',
      Component: WorkspaceDashboardPage,
    },
    ...core.slice(0, afterUsage),
    {
      id: 'agent-budgets',
      label: t('agentBudgets.title'),
      icon: WalletCards,
      group: 'ai',
      Component: WorkspaceAgentBudgetsPage,
    },
    {
      id: 'http-tools',
      label: 'HTTP Tools',
      icon: Wrench,
      group: 'ai',
      Component: HttpToolsPanel,
    },
    ...core.slice(afterUsage),
    {
      id: 'audit-log',
      label: t('auditLog.title'),
      icon: ScrollText,
      group: 'overview',
      Component: WorkspaceAuditLogPage,
    },
  ];
  if (workspace.role !== 'owner') return sections;
  return [
    ...sections,
    {
      id: 'portal',
      label: t('portal.title'),
      icon: Globe,
      group: 'workspace',
      Component: PortalPage,
    },
  ];
}
