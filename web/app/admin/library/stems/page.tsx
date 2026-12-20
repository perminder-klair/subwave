import type { Metadata } from 'next';
import StemsPage from '../../../../components/admin/StemsPage';

export const metadata: Metadata = { title: 'Stems' };

export default function AdminStemsPage() {
  return <StemsPage />;
}
