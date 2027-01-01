export interface ProgrammeExchangeLine {
  persona: { id?: string | null } | null | undefined;
  text: string;
}

// Intro/outro exchanges carry the programme's semantic opening/closing. A
// three-line form is valid only when the host opens and closes and a guest
// speaks between them; longer forms keep the same host frame.
export function completeProgrammeExchange(
  lines: readonly ProgrammeExchangeLine[],
  hostId: string | null | undefined,
): boolean {
  if (!hostId || lines.length < 3 || lines.length > 5) return false;
  if (lines[0]?.persona?.id !== hostId || lines[lines.length - 1]?.persona?.id !== hostId) return false;
  return lines.slice(1, -1).some(line => !!line.persona?.id && line.persona.id !== hostId);
}
