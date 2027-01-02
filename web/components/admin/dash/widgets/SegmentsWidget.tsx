'use client';

import { useInstalledSkillsQuery } from '../../skills/queries';
import { skillRunToast } from '../../skills/skill-run';
import { useDash } from '../DashContext';
import { firableSkills } from '../fire-pads';
import { SegmentsCard, skillPad, type FirePad } from '../SegmentsCard';
import { BANTER_SEGMENT, SEGMENTS } from '../types';

export function SegmentsWidget() {
  const { adminFetch, ready, status, busy, act } = useDash();
  // The station's skills, for their fire pads (shared with the Skills page's
  // cache: one read).
  const skillsQuery = useInstalledSkillsQuery(adminFetch, ready);

  // The fire pads: the built-in segments (banter only while a show has guest
  // co-hosts: a one-person exchange is a 400), then the enabled skills.
  const segmentPads: FirePad[] = [...SEGMENTS, ...((status?.activeShow?.guests?.length ?? 0) > 0 ? [BANTER_SEGMENT] : [])]
    .map((seg) => ({
      key: `seg:${seg.type}`,
      label: seg.label,
      icon: seg.icon,
      onFire: () => void act(`seg:${seg.type}`, '/dj/segment', { type: seg.type }, seg.label),
    }));
  const skillPads: FirePad[] = firableSkills(skillsQuery.data).map((sk) => {
    const label = sk.label || sk.name;
    return skillPad(sk, () => void act(`skill:${sk.name}`, '/dj/skill', { name: sk.name }, label, (j) => skillRunToast(label, j)));
  });

  return <SegmentsCard segments={segmentPads} skills={skillPads} busy={busy} />;
}
