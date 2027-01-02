// The city a browser's time zone is named for, for the Station step's guess.

// Chrome still reports these zones by the name they had before a rename. The
// geocoder answers the current name, and does not know the city by the old one:
// "Calcutta" finds towns in South Africa and Suriname.
const RENAMED: Record<string, string> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

/** The city a time zone is named for: "Europe/London" → "London". Empty for
 * a zone with no city in it (UTC, Etc/GMT+1). */
export function zoneCity(zone: string): string {
  if (!zone.includes('/') || zone.startsWith('Etc/')) return '';
  return (zone.split('/').pop() ?? '').replace(/_/g, ' ');
}

/** The zone by its current name. */
export function currentZone(zone: string): string {
  return RENAMED[zone] ?? zone;
}
