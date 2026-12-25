import { adminJson, type AdminFetch } from '../../../lib/admin-query';

export async function optInToStemGrids(adminFetch: AdminFetch): Promise<void> {
  const status = await adminJson<{ enabled: boolean }>(adminFetch, '/library/beat-grids', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  if (!status.enabled) throw new Error('Could not enable whole-track beat grids.');
}
