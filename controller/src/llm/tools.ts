// Public surface for the picker's music-discovery tools. Implementation in
// internal/tools/picker/ (one file per tool + the shared scope). Barrel so call
// sites keep importing from `llm/tools.js` unchanged.

export { buildPickerTools, pickerScope, PICKER_TOOLS } from './internal/tools/picker/index.js';
export type { PickerScope } from './internal/tools/picker/index.js';
export { PICKER_TOOL_TIMEOUT_MS } from './internal/tools/picker/defs.js';
export { waypointCandidatesOutside } from './internal/tools/picker/waypoint-steer.js';
export { exactRequestIn, exactRequestStop, readExactRequest } from './internal/tools/picker/exact-request.js';
export type { ExactRequestMark } from './internal/tools/picker/exact-request.js';

export { clearPickerSourceCache } from './internal/tools/picker/source-pool-cache.js';
