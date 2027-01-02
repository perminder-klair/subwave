import type { Metadata } from 'next';
import SubFlowDraft from '../../../../components/admin/SubFlowDraft';

export const metadata: Metadata = { title: 'Flows' };

export default function SubFlowPage() {
  return <SubFlowDraft />;
}
