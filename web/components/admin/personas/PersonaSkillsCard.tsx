'use client';
import { useController, type Control } from 'react-hook-form';
import type { PersonasFormValues, SkillCatalogEntry } from './types';
import { Card, Toggle } from '../ui';

interface PersonaSkillsCardProps {
  index: number;
  control: Control<PersonasFormValues>;
  skillCatalog: SkillCatalogEntry[];
}

export function PersonaSkillsCard({ index, control, skillCatalog }: PersonaSkillsCardProps) {
  const { field } = useController({ control, name: `personas.${index}.skills` });
  const skills = field.value;
  // Skills switched off station-wide can never fire regardless of the ticks
  // here, so listing them only invites toggles that do nothing. Older
  // controllers omit `enabled` — treat absent as on.
  const enabledSkills = skillCatalog.filter(s => s.enabled !== false);
  return (
    <Card flat title="Skills" sub="autonomous segments this persona runs">
      <p className="mb-2.5 max-w-[70ch] text-[12px] leading-snug text-muted">
        Only the skills ticked here can fire while this persona is on air. Skills
        switched off on the <strong>Skills</strong> page aren&apos;t listed.
      </p>
      {enabledSkills.length === 0 ? (
        <span className="text-[12px] text-muted">
          No skills are on station-wide. Turn some on from the Skills page.
        </span>
      ) : (
        <div className="grid gap-x-8 sm:grid-cols-2">
          {enabledSkills.map(s => {
            const on = skills.includes(s.name);
            return (
              <div
                key={s.name}
                className="grid grid-cols-[1fr_auto] items-center gap-4 border-b border-dashed border-separator-strong py-3"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-bold">{s.label || s.name}</div>
                  <div className="mt-0.5 line-clamp-2 text-[11px] text-muted" title={s.description || ''}>
                    {s.description}
                  </div>
                </div>
                <Toggle
                  on={on}
                  onClick={() => field.onChange(
                    on ? skills.filter(n => n !== s.name) : [...skills, s.name],
                  )}
                  ariaLabel={`Allow ${s.label || s.name}`}
                />
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
