// What a spoken line that answers no request may say about listeners and their
// requests (#2644). An hourly check once aired "a request from Elena": nobody
// of that name had asked for anything, and nothing in the prompt said so. The
// reasoning, and which writer carries which clause, is in
// docs/internals/broadcast.md ("A line that answers no request").
//
// Code-owned on purpose: the operator can replace the DJ prompt template, so a
// rule there is one a station can lose. The request writers carry neither
// clause. Theirs say the opposite, that the real requester is greeted by name
// (scripts.ts REQUESTER_GREETING_CLAUSE).

// For a line that never thanks anyone, real or not: the hourly check and the
// station ident. An hourly or ident tone (context.ts ANGLES) must not ask for
// what this forbids, because a tone beats a rule (#2056).
export const NO_REQUEST_CLAUSE = 'No listener request is attached to this line.'
  + ' Do not say or imply that anyone asked for, sent in or dedicated anything, and do not name a listener.';

// For a line whose recap or source data can hold a real request, so a mention
// may be true: links, solo skill segments, the solo programme open and close,
// and the show sign-off and handoff greeting. Bans only the invention. The
// operator's styled announcement carries neither clause: they may be crediting
// a real person.
export const NO_INVENTED_REQUESTER_CLAUSE = 'Never invent a listener request, a dedication or the name of a requester.';
