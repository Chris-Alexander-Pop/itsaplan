'use client';

import { ActivityIcon } from '@animateicons/react/lucide/activity-icon';
import { CirclePlayIcon } from '@animateicons/react/lucide/circle-play-icon';
import { ClipboardListIcon } from '@animateicons/react/lucide/clipboard-list-icon';
import { GitPullRequestIcon } from '@animateicons/react/lucide/git-pull-request-icon';
import { LayersIcon } from '@animateicons/react/lucide/layers-icon';
import { MonitorSmartphoneIcon } from '@animateicons/react/lucide/monitor-smartphone-icon';
import { RocketIcon } from '@animateicons/react/lucide/rocket-icon';
import { WorkflowIcon } from '@animateicons/react/lucide/workflow-icon';
import { useTranslations } from 'next-intl';
import type { HomeMenu, HomeSection, HomeSections } from '@/utils/homeSections';
import PortalPage from '@/features/forms/PortalPage';
import WorkflowsPage from '@/features/workflows/WorkflowsPage';
import {
  CommandCenterWithRemoteGit,
  MobileCommandCenterWithRemoteGit,
} from '@/components/dev-intel/CommandCenterWithRemoteGit';
import PullRequestsPage from '@/features/pull-requests/PullRequestsPage';
import CiActionsPage from '@/features/ci-actions/CiActionsPage';
import PortfolioManagerPage from '@/features/projects/PortfolioManagerPage';
import ReleasesPage from '@/features/releases/ReleasesPage';

export default function useHomeSections(core: HomeMenu): HomeSections {
  const tNav = useTranslations('nav');
  const t = useTranslations('sections.settings');
  const withRequests = insertAfter(core.sections, 'inbox', {
    slug: 'requests',
    label: tNav('allRequests'),
    icon: ClipboardListIcon,
    Component: PortalPage,
  });
  const withWorkflows = insertAfter(withRequests, 'schedules', {
    slug: 'workflows',
    label: t('workflows.label'),
    icon: WorkflowIcon,
    group: 'ai-team',
    Component: WorkflowsPage,
  });
  const withDevIntel = insertAfter(withWorkflows, 'dashboards', {
    slug: 'dev-intel',
    label: tNav('devIntel'),
    icon: ActivityIcon,
    group: 'insights',
    Component: CommandCenterWithRemoteGit,
  });
  const withPullRequests = insertAfter(withDevIntel, 'dev-intel', {
    slug: 'pull-requests',
    label: 'Pull Requests',
    icon: GitPullRequestIcon,
    group: 'insights',
    Component: PullRequestsPage,
  });
  const withActions = insertAfter(withPullRequests, 'pull-requests', {
    slug: 'actions',
    label: 'CI Actions',
    icon: CirclePlayIcon,
    group: 'insights',
    Component: CiActionsPage,
  });
  const withReleases = insertAfter(withActions, 'actions', {
    slug: 'releases',
    label: 'Releases',
    icon: RocketIcon,
    group: 'insights',
    Component: ReleasesPage,
  });
  const withPortfolio = insertAfter(withReleases, 'releases', {
    slug: 'portfolio',
    label: 'Portfolio',
    icon: LayersIcon,
    group: 'insights',
    Component: PortfolioManagerPage,
  });
  const sections = insertAfter(withPortfolio, 'portfolio', {
    slug: 'mobile',
    label: 'Mobile',
    icon: MonitorSmartphoneIcon,
    group: 'insights',
    Component: MobileCommandCenterWithRemoteGit,
  });
  return { ...core, sections, pending: false };
}

function insertAfter(sections: HomeSection[], slug: string, section: HomeSection) {
  const at = sections.findIndex((one) => one.slug === slug) + 1;
  return [...sections.slice(0, at), section, ...sections.slice(at)];
}
