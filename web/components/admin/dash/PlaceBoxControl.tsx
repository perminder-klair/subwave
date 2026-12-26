'use client';

import styles from './DashGrid.module.css';
import type { DashRow, DropTarget } from './grid-layout';

export function PlaceBoxControl({ id, rows, labels, onPlace }: {
  id: string; rows: DashRow[]; labels: Map<string, string>; onPlace: (target: DropTarget) => void;
}) {
  const options: { label: string; target: DropTarget }[] = [];
  rows.forEach((row, index) => {
    const names = [...row.full, ...row.left, ...row.right].filter(box => box !== id)
      .map(box => labels.get(box) ?? box).join(', ');
    if (!names) return;
    options.push({ label: `New row before row ${index + 1}`, target: { row: index, slot: 'full', insert: true } });
    for (const slot of ['left', 'right'] as const) {
      const column = row[slot].filter(box => box !== id);
      column.forEach((box, position) => options.push({
        label: `Row ${index + 1}, ${slot}, before ${labels.get(box) ?? box}`,
        target: { row: index, slot, index: position },
      }));
      options.push({ label: `Row ${index + 1}, ${slot} (${names})`, target: { row: index, slot } });
    }
  });
  options.push({ label: 'New row at end', target: { row: rows.length, slot: 'full', insert: true } });
  return <select className={styles.placeSelect} aria-label={`Place ${labels.get(id) ?? id}`} value=""
    onChange={event => {
      const option = options[Number(event.target.value)];
      if (option) onPlace(option.target);
    }}>
    <option value="" disabled>Place…</option>
    {options.map((option, index) => <option key={index} value={index}>{option.label}</option>)}
  </select>;
}
