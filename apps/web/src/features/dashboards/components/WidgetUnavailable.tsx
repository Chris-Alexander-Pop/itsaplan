import { useTranslations } from 'next-intl';
import WidgetEmpty from './widgets/WidgetEmpty';

// A saved widget without a registered renderer, such as an unknown type written via API.
export default function WidgetUnavailable() {
  const t = useTranslations('dashboards');
  return <WidgetEmpty>{t('unknownWidget')}</WidgetEmpty>;
}
