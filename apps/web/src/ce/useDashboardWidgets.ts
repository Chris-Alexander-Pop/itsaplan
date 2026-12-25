'use client';

import type { ProjectDetail } from '@/lib/api/endpoints/projects';
import type { WidgetKind } from '@/utils/dashboardWidgetKinds';
import { WIDGET_PREVIEWS, type ReportWidgetType } from '@/features/dashboards/utils/widgetPreviews';

const reportWidget = (
  type: ReportWidgetType,
  group: string,
  w: number,
  h: number,
  only: Pick<WidgetKind, 'where' | 'needs'> = {},
): WidgetKind => ({
  type,
  group,
  w,
  h,
  minH: h,
  config: {},
  preview: WIDGET_PREVIEWS[type],
  ...only,
});

const REPORT_WIDGETS: WidgetKind[] = [
  reportWidget('report_figures', 'reports', 12, 3),
  reportWidget('report_compare', 'reports', 12, 7, { where: 'home' }),
  reportWidget('report_flow', 'reports', 6, 7),
  reportWidget('report_cycle_time', 'reports', 6, 7),
  reportWidget('report_stuck', 'reports', 6, 7),
  reportWidget('report_time', 'reports', 6, 7),
  reportWidget('report_table', 'reports', 6, 7),
  reportWidget('report_forecast', 'reports', 6, 7),
  reportWidget('roadmap', 'initiatives', 12, 8, { needs: 'initiatives' }),
];

// Returns core dashboard widgets along with report and roadmap widget kinds.
export default function useDashboardWidgets(
  core: WidgetKind[],
  _project: ProjectDetail,
): WidgetKind[] {
  return [...core, ...REPORT_WIDGETS];
}
