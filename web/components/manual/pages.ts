// The manual's page list — order drives both the sidebar contents and the
// prev/next links. Kept in a plain module (no 'use client') so it can be
// imported by both the client nav and the server page components.
export interface ManualPageEntry {
  href: string;
  label: string;
}

export const MANUAL_PAGES: ManualPageEntry[] = [
  { href: '/manual', label: 'Overview' },
  { href: '/manual/getting-started', label: 'Getting Started' },
  { href: '/manual/requests', label: 'Making Requests' },
  { href: '/manual/clients', label: 'Listen With' },
  { href: '/manual/shortcuts', label: 'Keyboard Shortcuts' },
  { href: '/manual/dj', label: 'How the DJ Works' },
  { href: '/manual/skills', label: 'Custom Skills' },
  { href: '/manual/admin', label: 'Admin & Settings' },
  { href: '/manual/alexa', label: 'Alexa' },
  { href: '/manual/observatory', label: 'Library Observatory' },
  { href: '/manual/themes', label: 'Skins & Themes' },
  { href: '/manual/cli', label: 'The Operator CLI' },
  { href: '/manual/llm', label: 'Models & Tokens' },
  { href: '/manual/voices', label: 'Voices & TTS' },
  { href: '/manual/analysis', label: 'Acoustic Analysis' },
  { href: '/manual/music-sources', label: 'Music Sources' },
  { href: '/manual/mcp', label: 'Agent Access' },
  { href: '/manual/concepts', label: 'Concepts' },
  { href: '/manual/sleeve-notes', label: 'Extended Sleeve Notes' },
  { href: '/manual/faq', label: 'FAQ' },
];
