import type { Assignee } from '@/lib/api/endpoints/projects';
import HarnessModelSelect from '@/components/common/fields/HarnessModelSelect';
import { harnessModelChoices } from '@/features/ai-chat/utils/agentModelLabel';
import { useProjectAgents } from '@/hooks/useProjectAgents';

// The harness model for the issue's current delegate. Hidden until an agent is chosen.
export default function DelegateModelSelect({
  assignees,
  delegateUserId,
  value,
  onChange,
  readOnly,
}: {
  assignees: Assignee[];
  delegateUserId: string | null;
  value: string | null;
  onChange: (model: string | null) => void;
  readOnly?: boolean;
}) {
  const agent = assignees.find((a) => a.kind === 'agent' && a.userId === delegateUserId);
  const live = useProjectAgents().data?.find((one) => one.userId === delegateUserId);
  if (!agent) return null;
  return (
    <HarnessModelSelect
      models={harnessModelChoices(
        live?.harnessModels ?? agent.harnessModels,
        live?.model ?? agent.model,
        value,
      )}
      value={value}
      onChange={onChange}
      readOnly={readOnly}
    />
  );
}
