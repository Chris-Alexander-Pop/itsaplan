'use client';

import { Cpu } from 'lucide-react';
import type { AgentFormValue } from '../../utils/agentForm';
import { TeamFormSection } from '../TeamFormSection';
import HarnessModelSelect from '@/components/common/fields/HarnessModelSelect';
import { harnessModelChoices } from '@/features/ai-chat/utils/agentModelLabel';
import { useTranslations } from 'next-intl';

// The default harness model an external agent's runner should pass. The catalog is
// whatever that runner last published; a typed id still works before it has.
export default function AgentHarnessModelSection({
  open,
  onOpenChange,
  value,
  onChange,
  models,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: AgentFormValue;
  onChange: (patch: Partial<AgentFormValue>) => void;
  models: string[];
}) {
  const t = useTranslations('teams.agents');
  return (
    <TeamFormSection
      open={open}
      onOpenChange={onOpenChange}
      icon={Cpu}
      title={t('model')}
      hint={t('harnessModelHint')}
    >
      <div className="max-w-[320px] space-y-1.5">
        <span className="text-sm font-medium">{t('model')}</span>
        <HarnessModelSelect
          variant="field"
          models={harnessModelChoices(models, value.model)}
          value={value.model.trim() || null}
          onChange={(model) => onChange({ model: model ?? '' })}
        />
        {models.length === 0 && (
          <p className="text-xs text-muted-foreground">{t('harnessModelsEmpty')}</p>
        )}
      </div>
    </TeamFormSection>
  );
}
