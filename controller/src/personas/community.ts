// The community DJ-persona catalog lives in the `community` repo and is fetched
// live (community/registry.ts); routes/personas.ts and routes/public.ts read it
// from here.
//
// A community persona carries only portable knobs (displayName, tagline, soul,
// frequency, scriptLength, tone dials, language) + provenance. Station-specific
// fields (id, tts, avatar, skills) are applied by the install route
// (routes/personas.ts POST /personas/community/:slug/install).
export {
  communityPersonas as listCommunityPersonas,
  readCommunityPersona,
} from '../community/registry.js';
