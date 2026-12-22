'use client';

import { useState, type ReactNode } from 'react';
import { Check, Cpu } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Pill } from '@/components/common/fields/Pill';
import { AgentComboboxTrigger } from '@/features/teams/components/ai-agents/AgentComboboxTrigger';
import { harnessModelChoices } from '@/features/ai-chat/utils/agentModelLabel';

// Picks a harness model id, or the harness default. The catalog comes from the
// runner; a typed id is accepted even when it is not in that list.
export default function HarnessModelSelect({
  models,
  value,
  onChange,
  readOnly,
  disabled,
  variant = 'pill',
  trigger,
}: {
  models: string[];
  value: string | null;
  onChange: (model: string | null) => void;
  readOnly?: boolean;
  disabled?: boolean;
  variant?: 'pill' | 'field' | 'compact';
  trigger?: ReactNode;
}) {
  const t = useTranslations('issue.fieldSelects');
  const tAgents = useTranslations('teams.agents');
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const choices = harnessModelChoices(models, value);
  const query = search.trim();
  const showCustom = query.length > 0 && !choices.includes(query);
  const label = value ?? t('harnessDefault');

  const select = (model: string | null) => {
    onChange(model);
    setSearch('');
    setOpen(false);
  };

  const pill = (
    <Pill active={value != null}>
      <Cpu />
      <span className="truncate">{label}</span>
    </Pill>
  );

  return (
    <Popover open={open} onOpenChange={readOnly || disabled ? undefined : setOpen}>
      {variant === 'field' ? (
        <AgentComboboxTrigger
          value={value ?? ''}
          placeholder={tAgents('harnessDefault')}
          open={open}
          disabled={disabled || readOnly}
        />
      ) : (
        <PopoverTrigger asChild disabled={readOnly || disabled}>
          {trigger ??
            (variant === 'compact' ? (
              <button
                type="button"
                className="max-w-40 truncate rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {label}
              </button>
            ) : (
              pill
            ))}
        </PopoverTrigger>
      )}
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput
            placeholder={tAgents('searchModel')}
            value={search}
            onValueChange={setSearch}
          />
          <CommandList className="max-h-[16rem]">
            {!showCustom && choices.length === 0 && (
              <CommandEmpty>{tAgents('noModels')}</CommandEmpty>
            )}
            <CommandGroup>
              <CommandItem value={t('harnessDefault')} onSelect={() => select(null)}>
                <span className="flex-1 truncate">{t('harnessDefault')}</span>
                {value == null && <Check className="ms-auto size-4" />}
              </CommandItem>
              {showCustom && (
                <CommandItem value={query} onSelect={() => select(query)}>
                  {tAgents('useCustomModel', { query })}
                </CommandItem>
              )}
              {choices.map((id) => (
                <CommandItem key={id} value={id} onSelect={() => select(id)}>
                  <span className="flex-1 truncate font-mono text-xs">{id}</span>
                  {value === id && <Check className="ms-auto size-4" />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
