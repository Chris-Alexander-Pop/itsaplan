import type { Assignee } from '@/lib/api/endpoints/projects';
import HarnessModelSelect from '@/components/common/fields/HarnessModelSelect';
import { harnessModelChoices } from '@/features/ai-chat/utils/agentModelLabel';
import { AgentExecutionModeControl } from '@/features/runner-queue/components/ExecutionModeToggle';
import { useProjectAgents } from '@/hooks/useProjectAgents';

// The harness model (and local execution mode for external agents) for the issue's current
// delegate. Hidden until an agent is chosen.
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
  const externalAgentId = live?.kind === 'external' ? live.id : null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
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
      {externalAgentId != null && (
        <AgentExecutionModeControl agentId={externalAgentId} disabled={readOnly} />
      )}
    </div>
  );
}
