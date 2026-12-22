import type { ChatAgent } from '@/lib/api/endpoints/agents';

// The agent's model as shown in the chat UI: the model key plus its provider's
// catalog label. `providerLabel` maps a provider key to that label.
export function agentModelLabel(
  agent: ChatAgent,
  providerLabel: (key: string) => string,
  // What an agent with no model chosen reads as.
  noModel: string,
) {
  if (!agent.model) return noModel;
  return agent.modelProvider
    ? `${agent.model} · ${providerLabel(agent.modelProvider)}`
    : agent.model;
}

// The models an external agent can be dispatched with: the catalog its runner
// published, plus the current choice and the agent default when those are not in it.
export function harnessModelChoices(
  models: string[] | undefined,
  ...extra: Array<string | null | undefined>
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...(models ?? []), ...extra]) {
    const trimmed = id?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}
