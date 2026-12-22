'use client';

import type { ChatAgent } from '@/lib/api/endpoints/agents';
import HarnessModelSelect from '@/components/common/fields/HarnessModelSelect';
import { harnessModelChoices } from '../../utils/agentModelLabel';

// The model the next message to an external agent should use. Internal agents keep
// the model from their settings.
export function ChatModelPicker({
  agent,
  value,
  onChange,
  disabled,
  variant = 'compact',
}: {
  agent: ChatAgent;
  value: string | null;
  onChange: (model: string | null) => void;
  disabled?: boolean;
  variant?: 'pill' | 'compact';
}) {
  if (agent.kind !== 'external') return null;
  return (
    <HarnessModelSelect
      variant={variant}
      models={harnessModelChoices(agent.harnessModels, agent.model, value)}
      value={value}
      onChange={onChange}
      disabled={disabled}
    />
  );
}
