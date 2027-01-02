import Omarchy from '@/components/setup/Omarchy';
import { pageMeta } from '@/lib/seo';

export const metadata = pageMeta({
  title: 'SUB/WAVE — Setup · Omarchy',
  description:
    'SUB/WAVE in the Omarchy bar: add the plugin, get the desktop app, and start your own AI DJ radio station on this computer.',
  path: '/setup/omarchy',
});

export default function OmarchySetupPage() {
  return <Omarchy />;
}
